import webpush from "web-push";
import { collections, getCollection, nextId, withoutMongoId } from "@workspace/db";
import { getAccountBalance } from "./accounts";
import { sumExpensesForCategory } from "./budgeting";
import { periodRange } from "./dates";

let sourceIndexReady: Promise<void> | null = null;

export async function notifyUser(profileId: number, title: string, message: string, href = "/studio") {
  const now = new Date();
  const notifications = await getCollection(collections.notifications);
  const notification = {
    id: await nextId(collections.notifications),
    profileId,
    title,
    message,
    type: "account",
    href,
    readAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await notifications.insertOne(notification);
  await sendPush(profileId, { title, body: message, url: href });
  return notification;
}

export async function notifyUserOnce(profileId: number, sourceKey: string, title: string, message: string, href: string) {
  const notifications = await getCollection(collections.notifications);
  sourceIndexReady ??= notifications
    .createIndex(
      { profileId: 1, sourceKey: 1 },
      { unique: true, partialFilterExpression: { sourceKey: { $type: "string" } }, name: "profile_notification_source_unique" },
    )
    .then(() => undefined)
    .catch((error) => {
      sourceIndexReady = null;
      throw error;
    });
  await sourceIndexReady;
  const now = new Date();
  const result = await notifications.updateOne(
    { profileId, sourceKey },
    {
      $setOnInsert: {
        id: await nextId(collections.notifications),
        profileId,
        sourceKey,
        title,
        message,
        type: "alert",
        href,
        readAt: null,
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true },
  );
  if (result.upsertedCount) await sendPush(profileId, { title, body: message, url: href });
  return Boolean(result.upsertedCount);
}

export async function evaluateTransactionAlerts(
  profileId: number,
  accountId: number | null | undefined,
  categoryName: string | null | undefined,
): Promise<void> {
  try {
    const [prefsDoc, profileDoc] = await Promise.all([
      (await getCollection(collections.notificationPreferences)).findOne({ profileId }),
      (await getCollection(collections.profiles)).findOne({ id: profileId }),
    ]);
    const prefs: any = withoutMongoId(prefsDoc);
    const profile: any = withoutMongoId(profileDoc);
    const sym = profile?.currencySymbol ?? "₹";
    const timeZone = profile?.timezone ?? "UTC";
    const weekStarts = profile?.weekStarts ?? "monday";

    if (prefs?.budgets !== false && categoryName) {
      const budgets: any[] = await (await getCollection(collections.budgets))
        .find({ profileId, archivedAt: { $in: [null, undefined] }, active: { $ne: false } })
        .toArray();
      const targetBudget = budgets.find(
        (b) => typeof b.category === "string" && b.category.toLowerCase() === categoryName.toLowerCase(),
      );
      const limit = Number(targetBudget?.limitAmount ?? targetBudget?.amount ?? 0);
      if (targetBudget && limit > 0) {
        const range = periodRange(
          targetBudget.period === "daily"
            ? "today"
            : targetBudget.period === "weekly"
              ? "weekly"
              : targetBudget.period === "yearly"
                ? "yearly"
                : "monthly",
          timeZone,
          weekStarts,
        );
        const periodExpenses: any[] = await (await getCollection(collections.transactions))
          .find({
            profileId,
            type: "expense",
            deletedAt: { $in: [null, undefined] },
            status: { $nin: ["void", "pending"] },
            date: { $gte: range.from, $lte: range.to },
          })
          .toArray();
        const spent = sumExpensesForCategory(periodExpenses, targetBudget.category);
        const warnPct = Number(targetBudget.alertThreshold ?? 85);
        const pct = Math.round((spent / limit) * 100);
        if (spent >= limit) {
          await notifyUserOnce(
            profileId,
            `budget-over-${targetBudget.id}-${range.from}`,
            `${targetBudget.category} budget exceeded`,
            `Spent ${sym}${spent.toFixed(0)} of your ${sym}${limit.toFixed(0)} ${targetBudget.period || "monthly"} limit (${pct}%).`,
            "/budgets",
          );
        } else if (pct >= warnPct) {
          await notifyUserOnce(
            profileId,
            `budget-warn-${targetBudget.id}-${range.from}`,
            `${targetBudget.category} budget at ${pct}%`,
            `Approaching your ${sym}${limit.toFixed(0)} ${targetBudget.period || "monthly"} limit (${sym}${spent.toFixed(0)} spent).`,
            "/budgets",
          );
        }
      }
    }

    if (prefs?.lowBalance !== false && accountId) {
      const account: any = withoutMongoId(
        await (await getCollection(collections.accounts)).findOne({ id: accountId, profileId }),
      );
      if (account && account.type !== "credit_card") {
        const threshold = Number(prefs?.lowBalanceThreshold ?? 500);
        const balance = await getAccountBalance(profileId, accountId);
        if (balance < threshold) {
          const dayKey = new Date().toISOString().slice(0, 10);
          await notifyUserOnce(
            profileId,
            `low-bal-${accountId}-${dayKey}`,
            `Low balance: ${account.name}`,
            `Balance is ${sym}${balance.toFixed(2)}, below your ${sym}${threshold.toFixed(0)} alert threshold.`,
            "/accounts",
          );
        }
      }
    }
  } catch {
    /* alert checks must never fail transaction creation */
  }
}

export function pushConfigured() {
  return Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT);
}

export async function sendPush(profileId: number, payload: { title: string; body: string; url?: string }) {
  if (!pushConfigured()) return;
  const subscriptions = await getCollection(collections.pushSubscriptions);
  const rows = await subscriptions.find({ profileId }).toArray();
  await Promise.all(
    rows.map(async (row: any) => {
      try {
        await webpush.sendNotification(
          { endpoint: row.endpoint, keys: row.keys },
          JSON.stringify(payload),
          {
            TTL: 60 * 60,
            urgency: "normal",
            vapidDetails: {
              subject: process.env.VAPID_SUBJECT!,
              publicKey: process.env.VAPID_PUBLIC_KEY!,
              privateKey: process.env.VAPID_PRIVATE_KEY!,
            },
          },
        );
      } catch (error: any) {
        if (error?.statusCode === 404 || error?.statusCode === 410) {
          await subscriptions.deleteOne({ id: row.id, profileId });
        }
      }
    }),
  );
}
