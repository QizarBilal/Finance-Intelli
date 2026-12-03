import { Router } from "express";
import {
  collections,
  getCollection,
  nextId,
  withMongoTransaction,
  withoutMongoId,
  withoutMongoIds,
} from "@workspace/db";
import { requireAuth } from "../middlewares/auth";
import {
  CreateTransactionBody,
  UpdateTransactionBody,
  GetTransactionParams,
  UpdateTransactionParams,
  DeleteTransactionParams,
  ListTransactionsQueryParams,
} from "@workspace/api-zod";
import { ensureDefaultAccount } from "../lib/accounts";
import { writeAudit } from "../lib/audit";
import { upsertTransactionCategory } from "../lib/categories";
import { evaluateTransactionAlerts } from "../lib/notifications";

const router = Router();
const active = { $in: [null, undefined] };
const cleanNullable = (value: unknown) => {
  if (typeof value !== "string") return value ?? null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

function serializeTransaction(t: any) {
  return {
    ...t,
    _id: undefined,
    amount: Number(t.amount),
    createdAt: new Date(t.createdAt).toISOString(),
  };
}

router.get("/transactions", requireAuth, async (req, res) => {
  const parsed = ListTransactionsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const {
    type,
    category,
    dateFrom,
    dateTo,
    search,
    limit,
    offset,
    sortBy,
    sortOrder,
  } = parsed.data;
  const filter: any = {
    profileId: req.user!.userId,
    deletedAt: active,
    ...(req.query.includeVoid === "true" ? {} : { status: { $ne: "void" } }),
  };
  if (req.query.accountId != null && Number.isInteger(Number(req.query.accountId))) {
    filter.accountId = Number(req.query.accountId);
  }
  if (type) filter.type = type;
  if (category) filter.category = { $regex: `^${category.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" };
  if (dateFrom || dateTo)
    filter.date = {
      ...(dateFrom ? { $gte: dateFrom } : {}),
      ...(dateTo ? { $lte: dateTo } : {}),
    };
  if (search)
    filter.$or = ["description", "merchant", "category"].map((field) => ({
      [field]: {
        $regex: search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        $options: "i",
      },
    }));
  const transactions = await getCollection(collections.transactions);
  const sortField =
    sortBy === "amount"
      ? "amount"
      : sortBy === "category"
        ? "category"
        : "date";
  const [rows, total] = await Promise.all([
    transactions
      .find(filter)
      .sort({ [sortField]: sortOrder === "asc" ? 1 : -1, createdAt: -1 })
      .skip(offset ?? 0)
      .limit(limit ?? 50)
      .toArray(),
    transactions.countDocuments(filter),
  ]);
  res.json({ data: withoutMongoIds(rows).map(serializeTransaction), total });
});

router.patch("/transactions/bulk", requireAuth, async (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? Array.from(new Set<number>((req.body.ids as unknown[]).map(Number).filter((id): id is number => Number.isInteger(id) && id > 0)))
    : [];
  const nextType = ["income", "expense"].includes(req.body?.type) ? req.body.type : null;
  const nextStatus = ["pending", "cleared", "reconciled"].includes(req.body?.status) ? req.body.status : null;
  const categoryProvided = Object.prototype.hasOwnProperty.call(req.body ?? {}, "category");
  const categoryName = typeof req.body?.category === "string" ? req.body.category.trim().slice(0, 80) : "";
  if (!ids.length || ids.length > 100 || (!nextType && !categoryProvided && !nextStatus) || (categoryProvided && req.body.category !== null && !categoryName)) {
    res.status(400).json({ error: "Select 1 to 100 transactions and choose a valid update." });
    return;
  }
  const userId = req.user!.userId;
  const existing: any[] = await (await getCollection(collections.transactions)).find({
    id: { $in: ids }, profileId: userId, deletedAt: active,
  }).toArray();
  if (existing.length !== ids.length) {
    res.status(404).json({ error: "One or more selected transactions could not be found. Refresh the list and retry." });
    return;
  }
  if ((nextType || categoryProvided) && existing.some((row) => row.type === "transfer")) {
    res.status(400).json({ error: "Transfers cannot be changed with a bulk type or category action." });
    return;
  }
  const categoryIds = new Map<number, number | null>();
  if (categoryProvided) {
    for (const row of existing) {
      const type = nextType ?? row.type;
      categoryIds.set(row.id, categoryName ? await upsertTransactionCategory(userId, categoryName, type, false) : null);
    }
  }
  await withMongoTransaction(async (session) => {
    const txs = await getCollection(collections.transactions);
    for (const row of existing) {
      const update: any = { updatedAt: new Date() };
      if (nextType) { update.type = nextType; update.direction = nextType === "income" ? "credit" : "debit"; }
      if (nextStatus) update.status = nextStatus;
      if (categoryProvided) {
        update.category = categoryName || null;
        update.categoryId = categoryIds.get(row.id) ?? null;
      }
      await txs.updateOne({ id: row.id, profileId: userId, deletedAt: active }, {
        $set: update, $inc: { version: 1 },
      }, { session });
    }
  });
  await writeAudit(req, "bulk_update", "transaction", null, null, {
    ids, type: nextType, status: nextStatus, category: categoryProvided ? categoryName || null : undefined,
  });
  res.json({ updated: existing.length });
});

router.post("/transactions/bulk-delete", requireAuth, async (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? Array.from(new Set<number>((req.body.ids as unknown[]).map(Number).filter((id): id is number => Number.isInteger(id) && id > 0)))
    : [];
  if (!ids.length || ids.length > 100) {
    res.status(400).json({ error: "Select 1 to 100 transactions to delete." });
    return;
  }
  const userId = req.user!.userId;
  const txs = await getCollection(collections.transactions);
  const existing: any[] = await txs.find({ id: { $in: ids }, profileId: userId, deletedAt: active }).toArray();
  const transferGroups = existing.map((r) => r.transferGroupId).filter(Boolean);
  const now = new Date();
  const result = await txs.updateMany(
    {
      profileId: userId,
      deletedAt: active,
      $or: [
        { id: { $in: ids } },
        ...(transferGroups.length ? [{ transferGroupId: { $in: transferGroups } }] : []),
      ],
    },
    { $set: { deletedAt: now, updatedAt: now }, $inc: { version: 1 } },
  );
  await writeAudit(req, "bulk_delete", "transaction", null, null, { ids, deleted: result.modifiedCount });
  res.json({ deleted: result.modifiedCount });
});

router.post("/transactions", requireAuth, async (req, res) => {
  const parsed = CreateTransactionBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const userId = req.user!.userId;
  const data = parsed.data;
  if (data.type === "transfer") {
    res.status(400).json({ error: "Record transfers between two accounts using the transfer flow." });
    return;
  }
  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    res.status(400).json({ error: "Transaction amount must be greater than zero." });
    return;
  }
  const requested = Number(req.body?.accountId);
  const accountId =
    Number.isInteger(requested) && requested > 0
      ? requested
      : await ensureDefaultAccount(userId);
  const accounts = await getCollection(collections.accounts);
  if (!(await accounts.findOne({ id: accountId, profileId: userId, archivedAt: active }))) {
    res.status(404).json({ error: "Account not found" });
    return;
  }
  const categoryName = cleanNullable(data.category) as string | null;
  const categoryId = categoryName
    ? await upsertTransactionCategory(userId, categoryName, data.type, true)
    : null;
  const transactions = await getCollection(collections.transactions);
  const now = new Date();
  const transaction: any = {
    id: await nextId(collections.transactions),
    profileId: userId,
    accountId,
    categoryId,
    transferGroupId: null,
    type: data.type,
    direction: data.type === "income" ? "credit" : "debit",
    amount: Math.round(amount * 100) / 100,
    date: data.date,
    time: cleanNullable(data.time),
    category: categoryName,
    description: cleanNullable(data.description),
    paymentMethod: cleanNullable(data.paymentMethod),
    receipt: cleanNullable(data.receipt),
    location: cleanNullable(data.location),
    tags: cleanNullable(data.tags),
    notes: cleanNullable(data.notes),
    priority: data.priority ?? null,
    recurring: data.recurring ?? false,
    recurringFrequency: cleanNullable(data.recurringFrequency),
    needOrWant: data.type === "expense" ? (data.needOrWant ?? null) : null,
    taxDeductible: data.taxDeductible ?? false,
    status: ["pending", "cleared"].includes(req.body?.status)
      ? req.body.status
      : "cleared",
    merchant: cleanNullable(req.body?.merchant),
    version: 1,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await transactions.insertOne(transaction);
  await writeAudit(
    req,
    "create",
    "transaction",
    transaction.id,
    null,
    transaction,
  );
  if (transaction.status !== "pending") {
    await evaluateTransactionAlerts(req.user!.userId, transaction.accountId, transaction.category);
  }
  res.status(201).json(serializeTransaction(transaction));
});

router.get("/transactions/:id", requireAuth, async (req, res) => {
  const params = GetTransactionParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const transactions = await getCollection(collections.transactions);
  const transaction = withoutMongoId(
    await transactions.findOne({
      id: params.data.id,
      profileId: req.user!.userId,
      deletedAt: active,
    }),
  );
  if (!transaction) {
    res.status(404).json({ error: "Transaction not found" });
    return;
  }
  res.json(serializeTransaction(transaction));
});

router.patch("/transactions/:id", requireAuth, async (req, res) => {
  const params = UpdateTransactionParams.safeParse(req.params);
  const parsed = UpdateTransactionBody.safeParse(req.body);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const transactions = await getCollection(collections.transactions);
  const filter = {
    id: params.data.id,
    profileId: req.user!.userId,
    deletedAt: active,
  };
  const before: any = withoutMongoId(await transactions.findOne(filter));
  if (!before) {
    res.status(404).json({ error: "Transaction not found" });
    return;
  }
  if (
    req.body?.version != null &&
    Number(req.body.version) !== before.version
  ) {
    res
      .status(409)
      .json({
        error: "This transaction changed elsewhere. Refresh and retry.",
      });
    return;
  }
  const data: any = parsed.data;
  const isTransfer = before.type === "transfer" || Boolean(before.transferGroupId);
  if (data.amount != null && (!Number.isFinite(Number(data.amount)) || Number(data.amount) <= 0)) {
    res.status(400).json({ error: "Transaction amount must be greater than zero." });
    return;
  }
  if (!isTransfer && data.type === "transfer") {
    res.status(400).json({ error: "Create a transfer between two accounts instead of converting an income or expense." });
    return;
  }
  if (isTransfer && data.type != null && data.type !== "transfer") {
    res.status(400).json({ error: "Transfers cannot be converted into income or expense." });
    return;
  }

  const updates: any = { updatedAt: new Date() };
  for (const key of [
    "amount",
    "date",
    "time",
    "category",
    "description",
    "paymentMethod",
    "receipt",
    "location",
    "tags",
    "notes",
    "priority",
    "recurring",
    "recurringFrequency",
    "needOrWant",
    "taxDeductible",
  ] as const) {
    if (Object.prototype.hasOwnProperty.call(req.body, key)) {
      updates[key] = key === "amount"
        ? Math.round(Number(data[key]) * 100) / 100
        : cleanNullable(data[key]);
    }
  }

  if (!isTransfer && Object.prototype.hasOwnProperty.call(req.body, "accountId") && req.body.accountId != null) {
    const nextAccountId = Number(req.body.accountId);
    if (!Number.isInteger(nextAccountId) || nextAccountId <= 0) {
      res.status(400).json({ error: "Invalid account selected." });
      return;
    }
    const accountExists = await (await getCollection(collections.accounts)).findOne({
      id: nextAccountId,
      profileId: req.user!.userId,
      archivedAt: active,
    });
    if (!accountExists) {
      res.status(404).json({ error: "Account not found" });
      return;
    }
    updates.accountId = nextAccountId;
  }

  if (!isTransfer && (data.type === "income" || data.type === "expense")) {
    updates.type = data.type;
    updates.direction = data.type === "income" ? "credit" : "debit";
  }
  if (
    req.body?.status != null &&
    ["pending", "cleared", "reconciled", "void"].includes(req.body.status)
  )
    updates.status = req.body.status;
  if (Object.prototype.hasOwnProperty.call(req.body, "merchant"))
    updates.merchant = cleanNullable(req.body.merchant);
  if (
    !isTransfer &&
    (Object.prototype.hasOwnProperty.call(req.body, "category") || data.type != null)
  ) {
    const nextCategory = Object.prototype.hasOwnProperty.call(req.body, "category")
      ? (cleanNullable(data.category) as string | null)
      : before.category;
    updates.categoryId = nextCategory
      ? await upsertTransactionCategory(
          req.user!.userId,
          nextCategory,
          data.type ?? before.type,
          false,
        )
      : null;
  }

  let transaction: any;
  if (isTransfer && before.transferGroupId) {
    transaction = await withMongoTransaction(async (session) => {
      const siblingUpdates: any = { updatedAt: updates.updatedAt };
      for (const k of ["amount", "date", "description", "notes", "status"] as const) {
        if (k in updates) siblingUpdates[k] = updates[k];
      }
      await transactions.updateMany(
        {
          profileId: req.user!.userId,
          transferGroupId: before.transferGroupId,
          id: { $ne: before.id },
          deletedAt: active,
        },
        { $set: siblingUpdates, $inc: { version: 1 } },
        { session },
      );
      const updated = await transactions.findOneAndUpdate(
        filter,
        { $set: updates, $inc: { version: 1 } },
        { returnDocument: "after", session },
      );
      return withoutMongoId(updated);
    });
  } else {
    const updated = await transactions.findOneAndUpdate(
      filter,
      { $set: updates, $inc: { version: 1 } },
      { returnDocument: "after" },
    );
    transaction = withoutMongoId(updated);
  }
  await writeAudit(
    req,
    "update",
    "transaction",
    transaction.id,
    before,
    transaction,
  );
  res.json(serializeTransaction(transaction));
});

router.delete("/transactions/:id", requireAuth, async (req, res) => {
  const params = DeleteTransactionParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: params.error.message });
    return;
  }
  const transactions = await getCollection(collections.transactions);
  const userId = req.user!.userId;
  const target: any = withoutMongoId(
    await transactions.findOne({ id: params.data.id, profileId: userId, deletedAt: active }),
  );
  if (!target) {
    res.status(404).json({ error: "Transaction not found" });
    return;
  }
  const now = new Date();
  if (target.transferGroupId) {
    await withMongoTransaction(async (session) => {
      await transactions.updateMany(
        { profileId: userId, transferGroupId: target.transferGroupId, deletedAt: active },
        { $set: { deletedAt: now, updatedAt: now }, $inc: { version: 1 } },
        { session },
      );
    });
  } else {
    await transactions.updateOne(
      { id: target.id, profileId: userId, deletedAt: active },
      { $set: { deletedAt: now, updatedAt: now }, $inc: { version: 1 } },
    );
  }
  await writeAudit(
    req,
    "soft_delete",
    "transaction",
    target.id,
    target,
    null,
  );
  res.sendStatus(204);
});

export default router;
