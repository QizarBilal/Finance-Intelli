import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router } from "express";
import officeCrypto from "officecrypto-tool";
import * as XLSX from "xlsx";
import {
  allocateIds,
  collections,
  getCollection,
  nextId,
  withMongoTransaction,
  withoutMongoId,
  withoutMongoIds,
} from "@workspace/db";
import { requireAuth, revokeSession } from "../middlewares/auth";
import { getAccountBalance } from "../lib/accounts";
import { writeAudit } from "../lib/audit";
import { upsertTransactionCategory } from "../lib/categories";
import { evaluateTransactionAlerts, notifyUser } from "../lib/notifications";
import {
  computeTransactionFingerprint,
  parseBankAlertText,
  parseStatementCsv,
} from "../lib/imports";

const router = Router(),
  active = { $in: [null, undefined] },
  text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function matchesRule(
  rule: any,
  row: { amount: number; description: string; merchant?: string | null },
) {
  const actual = String(
    rule.field === "amount"
      ? row.amount
      : rule.field === "merchant"
        ? row.merchant ?? row.description
        : (row as any)[rule.field] ?? "",
  ).toLowerCase();
  const expected = String(rule.value ?? "").toLowerCase();
  if (rule.operator === "contains") return actual.includes(expected);
  if (rule.operator === "starts_with") return actual.startsWith(expected);
  if (rule.operator === "equals") return actual === expected;
  const actualNum = Number(actual.replace(/,/g, ""));
  const expectedNum = Number(expected.replace(/,/g, ""));
  if (!Number.isFinite(actualNum) || !Number.isFinite(expectedNum)) return false;
  return rule.operator === "greater_than" ? actualNum > expectedNum : actualNum < expectedNum;
}
router.get("/rules", requireAuth, async (req, res) =>
  res.json(
    withoutMongoIds(
      await (
        await getCollection(collections.categorizationRules)
      )
        .find({ profileId: req.user!.userId })
        .sort({ priority: 1 })
        .toArray(),
    ),
  ),
);
router.post("/rules", requireAuth, async (req, res) => {
  const {
    name,
    field,
    operator,
    value,
    categoryId,
    merchant,
    priority = 100,
  } = req.body ?? {};
  if (
    !text(name) ||
    !["description", "merchant", "amount"].includes(field) ||
    ![
      "contains",
      "equals",
      "starts_with",
      "greater_than",
      "less_than",
    ].includes(operator) ||
    !text(String(value ?? ""))
  ) {
    res
      .status(400)
      .json({
        error: "Valid rule name, field, operator and value are required.",
      });
    return;
  }
  const now = new Date(),
    rule: any = {
      id: await nextId(collections.categorizationRules),
      profileId: req.user!.userId,
      name: text(name),
      field,
      operator,
      value: text(String(value)),
      categoryId: categoryId ? Number(categoryId) : null,
      merchant: text(merchant) || null,
      priority: Number(priority),
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
  await (await getCollection(collections.categorizationRules)).insertOne(rule);
  await writeAudit(req, "create", "categorization_rule", rule.id, null, rule);
  res.status(201).json(withoutMongoId(rule));
});
router.delete("/rules/:id", requireAuth, async (req, res) => {
  const r = await (
    await getCollection(collections.categorizationRules)
  ).deleteOne({ id: Number(req.params.id), profileId: req.user!.userId });
  if (!r.deletedCount) {
    res.status(404).json({ error: "Rule not found" });
    return;
  }
  res.sendStatus(204);
});
router.post("/imports/extract", requireAuth, async (req, res) => {
  const filename = text(req.body?.filename) || "statement.xlsx";
  const fileBase64 = text(req.body?.fileBase64);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!fileBase64) {
    res.status(400).json({ error: "Statement file content is required." });
    return;
  }

  let buffer: Buffer = Buffer.from(fileBase64, "base64");
  if (!buffer.length || buffer.length > 4 * 1024 * 1024) {
    res.status(400).json({ error: "Statement file must be non-empty and under 4 MB." });
    return;
  }

  // If the file is actually plain text / CSV / HTML disguised as .xls, extract directly
  const headText = buffer.subarray(0, 512).toString("utf8");
  const isSpreadsheetBinary =
    (buffer[0] === 0x50 && buffer[1] === 0x4b) || // PK zip (.xlsx)
    (buffer[0] === 0xd0 && buffer[1] === 0xcf); // OLE2 CFBF (.xls or encrypted .xlsx)

  if (!isSpreadsheetBinary && !/^\s*</.test(headText) && /\r?\n/.test(headText)) {
    res.json({ csv: buffer.toString("utf8"), filename });
    return;
  }

  try {
    if (isSpreadsheetBinary && officeCrypto.isEncrypted(buffer)) {
      if (!password) {
        res.status(422).json({
          code: "PASSWORD_REQUIRED",
          error: "This statement file is password-protected. Enter the file password to unlock it.",
        });
        return;
      }
      try {
        buffer = await officeCrypto.decrypt(buffer, { password });
      } catch {
        res.status(422).json({
          code: "INVALID_PASSWORD",
          error: "The statement password did not match. Check the password and try again.",
        });
        return;
      }
    }

    const workbook = XLSX.read(buffer, { type: "buffer", raw: false, cellDates: true });
    if (!workbook.SheetNames.length) {
      res.status(400).json({ error: "No worksheets were found inside this spreadsheet." });
      return;
    }

    const sheetCsvs = workbook.SheetNames.map((name) => ({
      name,
      csv: XLSX.utils.sheet_to_csv(workbook.Sheets[name], { blankrows: false }),
    })).filter((item) => item.csv.trim().length > 0);

    if (!sheetCsvs.length) {
      res.status(400).json({ error: "This spreadsheet appears to be empty." });
      return;
    }

    let chosen = sheetCsvs[0];
    for (const candidate of sheetCsvs) {
      try {
        parseStatementCsv(candidate.csv);
        chosen = candidate;
        break;
      } catch {
        // Keep searching sheets until a transaction table is found
      }
    }

    res.json({ csv: chosen.csv, sheetName: chosen.name, filename });
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "Could not read this Excel statement.",
    });
  }
});

router.post("/imports/preview", requireAuth, async (req, res) => {
  const accountId = Number(req.body?.accountId);
  const rawCsv = text(req.body?.csv);
  const structuredRows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  const mapping = req.body?.mapping;

  if (
    (!rawCsv && (!structuredRows || structuredRows.length === 0)) ||
    !(await (
      await getCollection(collections.accounts)
    ).findOne({ id: accountId, profileId: req.user!.userId, archivedAt: active }))
  ) {
    res.status(400).json({ error: "An active account and statement rows or CSV content are required." });
    return;
  }

  let headers: string[] = [];
  let parsedRows: Array<{
    row: number;
    date: string;
    amount: number;
    type: "income" | "expense" | null;
    description: string;
    category: string | null;
    reference: string | null;
    occurrence: number;
    fingerprint: string;
    valid: boolean;
    reason: string | null;
  }> = [];

  if (structuredRows) {
    const occurrences = new Map<string, number>();
    parsedRows = structuredRows.slice(0, 10000).map((item: any, index: number) => {
      const date = text(item?.date);
      const amount = Number(item?.amount);
      const type = item?.type === "income" || item?.type === "expense" ? item.type : null;
      const description = text(item?.description).slice(0, 240);
      const category = text(item?.category).slice(0, 80) || null;
      const reference = text(item?.reference).slice(0, 80) || null;
      const valid =
        /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(amount) &&
        amount > 0 &&
        Boolean(type) &&
        Boolean(description);

      let occurrence = Number.isInteger(Number(item?.occurrence)) && Number(item?.occurrence) >= 0
        ? Number(item.occurrence)
        : 0;
      if (valid && !reference && item?.occurrence == null) {
        const occKey = `${date}|${amount.toFixed(2)}|${description.toLowerCase().replace(/\s+/g, " ")}|${type}`;
        occurrence = occurrences.get(occKey) ?? 0;
        occurrences.set(occKey, occurrence + 1);
      }

      const reason = !/^\d{4}-\d{2}-\d{2}$/.test(date)
        ? "Invalid date"
        : !Number.isFinite(amount) || amount <= 0
          ? "Invalid amount"
          : !type
            ? "Unknown transaction type"
            : !description
              ? "Description is required"
              : null;

      return {
        row: Number.isInteger(Number(item?.row)) ? Number(item.row) : index + 2,
        date,
        amount: Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0,
        type,
        description,
        category,
        reference,
        occurrence,
        fingerprint: valid && type
          ? computeTransactionFingerprint(accountId, date, amount, description, type, reference, occurrence)
          : "",
        valid,
        reason,
      };
    });
  } else {
    let parsed;
    try {
      parsed = parseStatementCsv(rawCsv, mapping);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Could not parse CSV statement." });
      return;
    }
    headers = parsed.headers;
    parsedRows = parsed.rows.map((item) => ({
      ...item,
      description: item.description.slice(0, 240),
      category: item.category ? item.category.slice(0, 80) : null,
      fingerprint:
        item.valid && item.type
          ? computeTransactionFingerprint(
              accountId,
              item.date,
              item.amount,
              item.description,
              item.type,
              item.reference,
              item.occurrence,
            )
          : "",
    }));
  }

  const fingerprints = parsedRows.map((r) => r.fingerprint).filter(Boolean);
  const [existing, categories, rules]: [any[], any[], any[]] = await Promise.all([
    fingerprints.length
      ? (await getCollection(collections.transactions))
          .find({
            profileId: req.user!.userId,
            fingerprint: { $in: fingerprints },
            deletedAt: active,
          })
          .project({ fingerprint: 1 })
          .toArray()
      : Promise.resolve([]),
    (await getCollection(collections.categories)).find({ profileId: req.user!.userId }).toArray(),
    (await getCollection(collections.categorizationRules))
      .find({ profileId: req.user!.userId, enabled: true })
      .sort({ priority: 1 })
      .toArray(),
  ]);

  const seen = new Set<string>();
  const existingFingerprints = new Set(existing.map((r) => r.fingerprint));
  const preview = parsedRows.map((r) => {
    const duplicate = Boolean(r.fingerprint) && (existingFingerprints.has(r.fingerprint) || seen.has(r.fingerprint));
    if (r.fingerprint) seen.add(r.fingerprint);
    const match = rules.find((rule) => matchesRule(rule, r));
    const suggested = match?.categoryId
      ? categories.find((category) => category.id === match.categoryId && [category.type, "both"].includes(r.type))
      : null;
    const named = !match && r.category
      ? categories.find(
          (category) =>
            category.name?.toLowerCase() === r.category?.toLowerCase() &&
            [category.type, "both"].includes(r.type),
        )
      : null;
    return {
      ...r,
      category: suggested?.name ?? named?.name ?? r.category ?? null,
      categorySource: suggested ? "rule" : r.category ? "statement" : null,
      merchant: match?.merchant ?? null,
      duplicate,
      skip: false,
    };
  });

  const now = new Date();
  const batch: any = {
    id: await nextId(collections.importBatches),
    profileId: req.user!.userId,
    accountId,
    filename: text(req.body?.filename) || "statement.csv",
    totalRows: parsedRows.length,
    duplicateRows: preview.filter((r) => r.duplicate).length,
    mapping: mapping ?? null,
    status: "preview",
    createdAt: now,
    updatedAt: now,
  };
  await (await getCollection(collections.importBatches)).insertOne(batch);
  res.json({
    batchId: batch.id,
    headers,
    rows: preview,
    validRows: preview.filter((r) => r.valid && !r.duplicate && !r.skip).length,
  });
});

router.post("/imports/:batchId/commit", requireAuth, async (req, res) => {
  if (!Array.isArray(req.body?.rows)) {
    res.status(400).json({ error: "Import preview rows are required." });
    return;
  }
  const userId = req.user!.userId;
  const result = await withMongoTransaction(async (session) => {
    const batches = await getCollection(collections.importBatches);
    const batch: any = await batches.findOne(
      { id: Number(req.params.batchId), profileId: userId, status: "preview" },
      { session },
    );
    if (!batch) return null;

    const categoriesCol = await getCollection(collections.categories);
    const categories: any[] = await categoriesCol.find({ profileId: userId }, { session }).toArray();
    const rules: any[] = await (await getCollection(collections.categorizationRules))
      .find({ profileId: userId, enabled: true }, { session })
      .sort({ priority: 1 })
      .toArray();
    const txs = await getCollection(collections.transactions);

    const sourceRows = req.body.rows.slice(0, 10000);
    const activeRows = sourceRows.filter((row: any) => !row?.skip);
    const requested = activeRows.filter(
      (row: any) =>
        ["income", "expense"].includes(row?.type) &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(row?.date)) &&
        Number.isFinite(Number(row?.amount)) &&
        Number(row?.amount) > 0 &&
        Number(row?.amount) <= 1_000_000_000 &&
        text(row?.description).length > 0,
    );

    const invalidSkipped = activeRows.length - requested.length + (req.body.rows.length - sourceRows.length);
    const userSkipped = sourceRows.length - activeRows.length;

    const occurrences = new Map<string, number>();
    const prepared = requested.map((row: any) => {
      const description = text(row.description).slice(0, 240);
      const amount = Math.round(Number(row.amount) * 100) / 100;
      const type = row.type as "income" | "expense";
      const reference = text(row.reference).slice(0, 80) || null;
      let occurrence = Number.isInteger(Number(row.occurrence)) && Number(row.occurrence) >= 0
        ? Number(row.occurrence)
        : 0;
      if (!reference && row.occurrence == null) {
        const occKey = `${row.date}|${amount.toFixed(2)}|${description.toLowerCase().replace(/\s+/g, " ")}|${type}`;
        occurrence = occurrences.get(occKey) ?? 0;
        occurrences.set(occKey, occurrence + 1);
      }
      const fingerprint = computeTransactionFingerprint(
        batch.accountId,
        row.date,
        amount,
        description,
        type,
        reference,
        occurrence,
      );
      return { row, description, amount, type, reference, occurrence, fingerprint };
    });

    const allFingerprints = Array.from(new Set(prepared.map((item: { fingerprint: string }) => item.fingerprint)));
    const existingRows = allFingerprints.length
      ? await txs
          .find(
            { profileId: userId, fingerprint: { $in: allFingerprints }, deletedAt: active },
            { projection: { fingerprint: 1 }, session },
          )
          .toArray()
      : [];
    const existingFingerprints = new Set(existingRows.map((item: any) => item.fingerprint));

    const seen = new Set<string>();
    const accepted: typeof prepared = [];
    let duplicatesSkipped = 0;

    for (const item of prepared) {
      if (existingFingerprints.has(item.fingerprint) || seen.has(item.fingerprint)) {
        duplicatesSkipped++;
        continue;
      }
      seen.add(item.fingerprint);
      accepted.push(item);
    }

    const categoryCache = new Map<string, { id: number; name: string }>();
    for (const cat of categories) {
      if (cat.normalizedName) {
        categoryCache.set(`${cat.normalizedName}:${cat.type}`, { id: cat.id, name: cat.name });
      }
    }

    const resolveCategoryId = async (name: string | null, type: "income" | "expense") => {
      const cleanName = text(name).slice(0, 80);
      if (!cleanName) return { id: null, name: null };
      const norm = cleanName.toLocaleLowerCase();
      const cached = categoryCache.get(`${norm}:${type}`) ?? categoryCache.get(`${norm}:both`);
      if (cached) return cached;
      const newId = await upsertTransactionCategory(userId, cleanName, type, false, session);
      if (newId != null) {
        const entry = { id: newId, name: cleanName };
        categoryCache.set(`${norm}:${type}`, entry);
        return entry;
      }
      return { id: null, name: cleanName };
    };

    const startId = accepted.length ? await allocateIds(collections.transactions, accepted.length, session) : 0;
    const now = new Date();
    const docs: any[] = [];

    for (let i = 0; i < accepted.length; i++) {
      const { row, description, amount, type, reference, fingerprint } = accepted[i];
      const match = rules.find((rule) =>
        matchesRule(rule, { amount, description, merchant: row.merchant ?? description }),
      );
      const chosen = row.categoryEdited
        ? categories.find(
            (candidate) =>
              candidate.name?.toLowerCase() === text(row.category).toLowerCase() &&
              [candidate.type, "both"].includes(type),
          )
        : null;
      const matchedCategory = row.categoryEdited
        ? chosen
        : categories.find(
            (candidate) =>
              (match?.categoryId && candidate.id === match.categoryId && [candidate.type, "both"].includes(type)) ||
              (!match &&
                candidate.name?.toLowerCase() === text(row.category).toLowerCase() &&
                [candidate.type, "both"].includes(type)),
          );

      let categoryId = matchedCategory?.id ?? null;
      let categoryName = matchedCategory?.name ?? (text(row.category).slice(0, 80) || null);
      if (!categoryId && categoryName) {
        const upserted = await resolveCategoryId(categoryName, type);
        categoryId = upserted.id;
        categoryName = upserted.name;
      }

      docs.push({
        id: startId + i,
        profileId: userId,
        accountId: batch.accountId,
        importBatchId: batch.id,
        categoryId,
        type,
        direction: type === "income" ? "credit" : "debit",
        amount,
        date: row.date,
        description,
        category: categoryName,
        merchant: text(row.merchant).slice(0, 120) || match?.merchant || null,
        reference,
        status: "cleared",
        fingerprint,
        version: 1,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
    }

    if (docs.length) await txs.insertMany(docs, { ordered: true, session });
    await batches.updateOne(
      { id: batch.id, profileId: userId, status: "preview" },
      {
        $set: {
          status: "completed",
          importedRows: docs.length,
          duplicateRows: duplicatesSkipped,
          invalidRows: invalidSkipped,
          skippedRows: userSkipped,
          updatedAt: now,
        },
      },
      { session },
    );
    return {
      batchId: batch.id,
      accountId: batch.accountId,
      imported: docs.length,
      duplicatesSkipped,
      invalidSkipped,
      userSkipped,
      categoriesTouched: Array.from(new Set(docs.map((d) => d.category).filter(Boolean))) as string[],
    };
  });
  if (!result) {
    res.status(409).json({ error: "Import preview is missing or already committed." });
    return;
  }
  await writeAudit(req, "import", "import_batch", result.batchId, null, result);
  if (result.imported > 0) {
    await notifyUser(
      userId,
      `Statement import complete`,
      `Imported ${result.imported} transaction${result.imported === 1 ? "" : "s"}${result.duplicatesSkipped ? ` (${result.duplicatesSkipped} duplicate${result.duplicatesSkipped === 1 ? "" : "s"} skipped)` : ""}.`,
      "/transactions",
    ).catch(() => undefined);
    for (const cat of result.categoriesTouched.slice(0, 8)) {
      await evaluateTransactionAlerts(userId, result.accountId, cat);
    }
    if (!result.categoriesTouched.length) {
      await evaluateTransactionAlerts(userId, result.accountId, null);
    }
  }
  res.status(201).json({
    batchId: result.batchId,
    imported: result.imported,
    duplicatesSkipped: result.duplicatesSkipped,
    invalidSkipped: result.invalidSkipped,
    userSkipped: result.userSkipped,
  });
});

router.get("/imports", requireAuth, async (req, res) => {
  const batches: any[] = withoutMongoIds(await (await getCollection(collections.importBatches))
    .find({ profileId: req.user!.userId }).sort({ createdAt: -1 }).limit(25).toArray());
  const accounts: any[] = withoutMongoIds(await (await getCollection(collections.accounts))
    .find({ profileId: req.user!.userId }).toArray());
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  res.json(batches.map(({ mapping: _mapping, ...batch }) => ({ ...batch, accountName: names.get(batch.accountId) ?? "Archived account" })));
});

router.delete("/imports/:batchId", requireAuth, async (req, res) => {
  const userId = req.user!.userId;
  const undone = await withMongoTransaction(async (session) => {
    const batches = await getCollection(collections.importBatches);
    const batch: any = await batches.findOne({ id: Number(req.params.batchId), profileId: userId, status: "completed" }, { session });
    if (!batch) return null;
    const now = new Date();
    const txs = await getCollection(collections.transactions);
    const result = await txs.updateMany({ profileId: userId, importBatchId: batch.id, deletedAt: active }, {
      $set: { deletedAt: now, updatedAt: now }, $inc: { version: 1 },
    }, { session });
    await batches.updateOne({ id: batch.id, profileId: userId, status: "completed" }, {
      $set: { status: "undone", undoneRows: result.modifiedCount, undoneAt: now, updatedAt: now },
    }, { session });
    return { batchId: batch.id, undone: result.modifiedCount };
  });
  if (!undone) { res.status(404).json({ error: "Completed import not found or already undone." }); return; }
  await writeAudit(req, "undo_import", "import_batch", undone.batchId, null, undone);
  res.json(undone);
});

const hashSyncToken = (token: string) => createHash("sha256").update(token).digest("hex");

router.get("/bank-sync/tokens", requireAuth, async (req, res) => {
  const tokens: any[] = withoutMongoIds(
    await (await getCollection(collections.bankSyncTokens))
      .find({ profileId: req.user!.userId, revokedAt: active })
      .sort({ createdAt: -1 })
      .toArray(),
  );
  const accounts: any[] = await (await getCollection(collections.accounts))
    .find({ profileId: req.user!.userId })
    .toArray();
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  res.json(
    tokens.map(({ tokenHash: _hash, ...item }) => ({
      ...item,
      accountName: names.get(item.accountId) ?? "Account",
    })),
  );
});

router.post("/bank-sync/tokens", requireAuth, async (req, res) => {
  const accountId = Number(req.body?.accountId);
  const label = text(req.body?.label) || "Live bank alert feed";
  const account = await (await getCollection(collections.accounts)).findOne({
    id: accountId,
    profileId: req.user!.userId,
    archivedAt: active,
  });
  if (!account) {
    res.status(404).json({ error: "Select an active account for live sync." });
    return;
  }
  const secret = `fi_sync_${randomBytes(24).toString("base64url")}`;
  const now = new Date();
  const doc: any = {
    id: await nextId(collections.bankSyncTokens),
    profileId: req.user!.userId,
    accountId,
    label: label.slice(0, 80),
    tokenHash: hashSyncToken(secret),
    tokenPrefix: secret.slice(0, 14),
    lastSyncedAt: null,
    syncCount: 0,
    revokedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await (await getCollection(collections.bankSyncTokens)).insertOne(doc);
  await writeAudit(req, "create", "bank_sync_token", doc.id, null, { accountId, label: doc.label });
  res.status(201).json({
    id: doc.id,
    accountId,
    accountName: account.name,
    label: doc.label,
    tokenPrefix: doc.tokenPrefix,
    token: secret,
    createdAt: now.toISOString(),
  });
});

router.delete("/bank-sync/tokens/:id", requireAuth, async (req, res) => {
  const updated = await (await getCollection(collections.bankSyncTokens)).findOneAndUpdate(
    { id: Number(req.params.id), profileId: req.user!.userId, revokedAt: active },
    { $set: { revokedAt: new Date(), updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!updated) {
    res.status(404).json({ error: "Sync connection not found" });
    return;
  }
  await writeAudit(req, "revoke", "bank_sync_token", Number(req.params.id));
  res.sendStatus(204);
});

router.post("/bank-sync/webhook", async (req, res) => {
  const auth = req.headers.authorization;
  const rawToken =
    (typeof req.headers["x-webhook-secret"] === "string" ? req.headers["x-webhook-secret"].trim() : "") ||
    (auth?.startsWith("Bearer ") ? auth.slice(7).trim() : "");
  if (!rawToken) {
    res.status(401).json({ error: "Missing webhook secret token." });
    return;
  }
  const tokensCol = await getCollection(collections.bankSyncTokens);
  const tokenDoc: any = await tokensCol.findOne({
    tokenHash: hashSyncToken(rawToken),
    revokedAt: active,
  });
  if (!tokenDoc) {
    res.status(401).json({ error: "Invalid or revoked webhook secret." });
    return;
  }

  const account = await (await getCollection(collections.accounts)).findOne({
    id: tokenDoc.accountId,
    profileId: tokenDoc.profileId,
    archivedAt: active,
  });
  if (!account) {
    res.status(404).json({ error: "Linked account is archived or missing." });
    return;
  }

  const rawMessage = text(req.body?.text ?? req.body?.message ?? req.body?.sms ?? req.body?.body);
  const parsedAlert = rawMessage ? parseBankAlertText(rawMessage) : null;

  const amount = Number(req.body?.amount ?? parsedAlert?.amount);
  const type = ["income", "expense"].includes(req.body?.type)
    ? (req.body.type as "income" | "expense")
    : parsedAlert?.type ?? null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text(req.body?.date))
    ? text(req.body?.date)
    : parsedAlert?.date ?? new Date().toISOString().slice(0, 10);
  const description = (text(req.body?.description) || parsedAlert?.description || "").slice(0, 240);
  const reference = (text(req.body?.reference) || parsedAlert?.reference || "").slice(0, 80) || null;

  if (!type || !Number.isFinite(amount) || amount <= 0 || amount > 1_000_000_000 || !description) {
    res.status(400).json({
      error: "Could not extract a valid debit/credit amount and description from the payload.",
    });
    return;
  }

  const roundedAmount = Math.round(amount * 100) / 100;
  const fingerprint = computeTransactionFingerprint(
    tokenDoc.accountId,
    date,
    roundedAmount,
    description,
    type,
    reference,
    0,
  );
  const txsCol = await getCollection(collections.transactions);
  if (await txsCol.findOne({ profileId: tokenDoc.profileId, fingerprint, deletedAt: active })) {
    res.json({ status: "duplicate", fingerprint });
    return;
  }

  const [rules, categories]: [any[], any[]] = await Promise.all([
    (await getCollection(collections.categorizationRules))
      .find({ profileId: tokenDoc.profileId, enabled: true })
      .sort({ priority: 1 })
      .toArray(),
    (await getCollection(collections.categories)).find({ profileId: tokenDoc.profileId }).toArray(),
  ]);
  const match = rules.find((rule) => matchesRule(rule, { amount: roundedAmount, description }));
  const matchedCat = match?.categoryId
    ? categories.find((c) => c.id === match.categoryId && [c.type, "both"].includes(type))
    : null;
  const explicitCat = !matchedCat && text(req.body?.category) ? text(req.body.category).slice(0, 80) : null;
  const categoryId = matchedCat?.id ?? (explicitCat ? await upsertTransactionCategory(tokenDoc.profileId, explicitCat, type, true) : null);
  const categoryName = matchedCat?.name ?? explicitCat ?? null;

  const now = new Date();
  const tx: any = {
    id: await nextId(collections.transactions),
    profileId: tokenDoc.profileId,
    accountId: tokenDoc.accountId,
    categoryId,
    transferGroupId: null,
    type,
    direction: type === "income" ? "credit" : "debit",
    amount: roundedAmount,
    date,
    description,
    category: categoryName,
    merchant: text(req.body?.merchant).slice(0, 120) || match?.merchant || null,
    reference,
    paymentMethod: text(req.body?.paymentMethod) || "Bank Alert",
    status: "cleared",
    source: "bank_sync_webhook",
    fingerprint,
    version: 1,
    deletedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await txsCol.insertOne(tx);
  await tokensCol.updateOne(
    { id: tokenDoc.id },
    { $set: { lastSyncedAt: now, updatedAt: now }, $inc: { syncCount: 1 } },
  );
  await notifyUser(
    tokenDoc.profileId,
    `Live bank alert recorded`,
    `${tx.type === "income" ? "Credit" : "Debit"} of ${tx.amount} at ${tx.description} (${account.name}).`,
    "/transactions",
  ).catch(() => undefined);
  await evaluateTransactionAlerts(tokenDoc.profileId, tx.accountId, tx.category);
  res.status(201).json({ status: "imported", transaction: withoutMongoId(tx) });
});
router.get("/planning/forecast", requireAuth, async (req, res) => {
  const days = Math.min(365, Math.max(7, Number(req.query.days ?? 90))),
    since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10),
    accounts: any[] = await (
      await getCollection(collections.accounts)
    )
      .find({ profileId: req.user!.userId, archivedAt: active })
      .toArray(),
    txs: any[] = await (
      await getCollection(collections.transactions)
    )
      .find({
        profileId: req.user!.userId,
        deletedAt: active,
        status: { $nin: ["void", "pending"] },
        date: { $gte: since },
      })
      .toArray(),
    rem: any[] = await (
      await getCollection(collections.reminders)
    )
      .find({ profileId: req.user!.userId, isCompleted: false })
      .toArray(),
    balancesByAccount = await Promise.all(accounts.map(async (account) => ({
      currency: account.currency ?? "INR",
      balance: await getAccountBalance(req.user!.userId, account.id),
    }))),
    currencyBalances = Object.entries(balancesByAccount.reduce<Record<string, number>>((totals, row) => {
      totals[row.currency] = (totals[row.currency] ?? 0) + row.balance;
      return totals;
    }, {})).map(([currency, balance]) => ({ currency, balance })),
    hasMixedCurrencies = currencyBalances.length > 1,
    current = hasMixedCurrencies ? null : balancesByAccount.reduce((s, row) => s + row.balance, 0),
    daily = hasMixedCurrencies ? null :
      txs.reduce(
        (s, t) => s + (t.direction === "credit" ? 1 : -1) * Number(t.amount),
        0,
      ) / 90,
    until = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10),
    due = hasMixedCurrencies ? null : rem
      .filter((r) => r.dueDate <= until)
      .reduce((s, r) => s + Number(r.amount ?? 0), 0);
  res.json({
    currentBalance: current,
    currencyBalances,
    hasMixedCurrencies,
    days,
    dailyAverage: daily,
    scheduledOutflow: due,
    projectedBalance: current == null || daily == null || due == null ? null : current + daily * days - due,
    explanation:
      "Current cleared balances plus the trailing 90-day average movement, less scheduled reminders.",
  });
});
router.get("/planning/debt-payoff", requireAuth, async (req, res) => {
  const strategy =
      req.query.strategy === "avalanche" ? "avalanche" : "snowball",
    accounts: any[] = await (
      await getCollection(collections.accounts)
    )
      .find({
        profileId: req.user!.userId,
        type: { $in: ["credit_card", "loan"] },
        archivedAt: null,
      })
      .toArray(),
    rows = await Promise.all(
      accounts.map(async (a) => ({
        account: a,
        balance: Math.abs(await getAccountBalance(req.user!.userId, a.id)),
      })),
    );
  rows.sort((a, b) =>
    strategy === "avalanche"
      ? Number(b.account.interestRate ?? 0) -
        Number(a.account.interestRate ?? 0)
      : a.balance - b.balance,
  );
  res.json({
    strategy,
    order: rows.map(({ account, balance }) => ({
      id: account.id,
      name: account.name,
      balance,
      interestRate: Number(account.interestRate ?? 0),
      minimumPayment: Number(account.minimumPayment ?? 0),
    })),
  });
});
router.get("/saved-views", requireAuth, async (req, res) =>
  res.json(
    withoutMongoIds(
      await (
        await getCollection(collections.savedViews)
      )
        .find({ profileId: req.user!.userId })
        .toArray(),
    ),
  ),
);
router.post("/saved-views", requireAuth, async (req, res) => {
  const col = await getCollection(collections.savedViews),
    key = {
      profileId: req.user!.userId,
      name: text(req.body?.name),
      scope: text(req.body?.scope),
    },
    now = new Date();
  const row = await col.findOneAndUpdate(
    key,
    {
      $set: {
        filters: req.body?.filters ?? {},
        isDefault: Boolean(req.body?.isDefault),
        updatedAt: now,
      },
      $setOnInsert: {
        id: await nextId(collections.savedViews),
        ...key,
        createdAt: now,
      },
    },
    { upsert: true, returnDocument: "after" },
  );
  res.status(201).json(withoutMongoId(row));
});
router.post("/jobs", requireAuth, async (req, res) => {
  if (
    !new Set([
      "recurring",
      "report",
      "receipt",
      "bank_sync",
      "export",
      "notification",
    ]).has(req.body?.type)
  ) {
    res.status(400).json({ error: "Unsupported job type" });
    return;
  }
  const col = await getCollection(collections.jobs),
    key = text(req.body.idempotencyKey) || randomUUID(),
    existing = await col.findOne({
      profileId: req.user!.userId,
      idempotencyKey: key,
    });
  if (existing) {
    res.json({ duplicate: true });
    return;
  }
  const now = new Date(),
    job: any = {
      id: await nextId(collections.jobs),
      profileId: req.user!.userId,
      type: req.body.type,
      payload: req.body.payload ?? {},
      runAt: req.body.runAt ? new Date(req.body.runAt) : now,
      idempotencyKey: key,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };
  await col.insertOne(job);
  res.status(201).json(withoutMongoId(job));
});
router.post("/households", requireAuth, async (req, res) => {
  if (!text(req.body?.name)) {
    res.status(400).json({ error: "Household name is required" });
    return;
  }
  const now = new Date(),
    h: any = {
      id: await nextId(collections.households),
      name: text(req.body.name),
      ownerProfileId: req.user!.userId,
      createdAt: now,
      updatedAt: now,
    };
  await (await getCollection(collections.households)).insertOne(h);
  await (
    await getCollection(collections.householdMembers)
  ).insertOne({
    id: await nextId(collections.householdMembers),
    householdId: h.id,
    profileId: req.user!.userId,
    role: "owner",
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  res.status(201).json(withoutMongoId(h));
});
router.get("/households", requireAuth, async (req, res) => {
  const members: any[] = await (
      await getCollection(collections.householdMembers)
    )
      .find({ profileId: req.user!.userId, status: "active" })
      .toArray(),
    households: any[] = await (
      await getCollection(collections.households)
    )
      .find({ id: { $in: members.map((m) => m.householdId) } })
      .toArray();
  res.json(
    members.map((m) => ({
      household: withoutMongoId(households.find((h) => h.id === m.householdId)),
      role: m.role,
    })),
  );
});
router.get("/privacy/export", requireAuth, async (req, res) => {
  const id = req.user!.userId;
  const exportCollections = {
    accounts: collections.accounts,
    transactions: collections.transactions,
    budgets: collections.budgets,
    categories: collections.categories,
    goals: collections.goals,
    goalContributions: collections.goalContributions,
    reminders: collections.reminders,
    recurringRules: collections.recurringRules,
    subscriptions: collections.subscriptions,
    receipts: collections.receipts,
    creditSnapshots: collections.creditSnapshots,
    investments: collections.investments,
    taxTags: collections.taxTags,
    monthlyReviews: collections.monthlyReviews,
    savedViews: collections.savedViews,
    categorizationRules: collections.categorizationRules,
    notifications: collections.notifications,
    notificationPreferences: collections.notificationPreferences,
    importBatches: collections.importBatches,
    bankSyncTokens: collections.bankSyncTokens,
    reconciliations: collections.reconciliations,
    accountBalanceSnapshots: collections.accountBalanceSnapshots,
    householdMembers: collections.householdMembers,
    householdApprovals: collections.householdApprovals,
    audit: collections.auditLogs,
  } as const;
  const exported = Object.fromEntries(await Promise.all(
    Object.entries(exportCollections).map(async ([key, collection]) => [
      key,
      withoutMongoIds(await (await getCollection(collection)).find({ profileId: id }).toArray()),
    ]),
  ));
  const households = withoutMongoIds(await (await getCollection(collections.households))
    .find({ ownerProfileId: id }).toArray());
  const profile: any = await (
      await getCollection(collections.profiles)
    ).findOne({ id });
  if (profile) delete profile.passwordHash;
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="finance-intelli-data.json"',
  );
  res.json({
    exportedAt: new Date().toISOString(),
    profile: withoutMongoId(profile),
    households,
    ...exported,
  });
});
router.delete("/privacy/account", requireAuth, async (req, res) => {
  const col = await getCollection(collections.profiles),
    profile: any = await col.findOne({ id: req.user!.userId });
  if (
    !profile ||
    !(await bcrypt.compare(text(req.body?.password), profile.passwordHash))
  ) {
    res.status(403).json({ error: "Password confirmation failed" });
    return;
  }
  await writeAudit(req, "delete_account", "profile", profile.id);
  await col.deleteOne({ id: profile.id });
  await revokeSession(req, res);
  res.sendStatus(204);
});
export default router;
