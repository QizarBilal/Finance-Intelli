import {
  type ClientSession,
  type Collection,
  type Db,
  type Document,
  MongoClient,
} from "mongodb";

const databaseName = process.env.MONGODB_DATABASE || "finance_intelli";

declare global {
  // eslint-disable-next-line no-var
  var __financeIntelliMongoClient: Promise<MongoClient> | undefined;
}

let databaseOverride: Db | null = null;

/** Test-only hook allowing HTTP integration tests to bind an in-memory Db adapter. */
export function setDatabaseOverrideForTesting(db: Db | null): void {
  databaseOverride = db;
}

export const collections = {
  accounts: "accounts",
  accountBalanceSnapshots: "account-balance-snapshots",
  auditLogs: "audit-logs",
  bankSyncTokens: "bank-sync-tokens",
  billingSubscriptions: "billing-subscriptions",
  budgets: "budgets",
  categories: "categories",
  categorizationRules: "categorization-rules",
  creditSnapshots: "credit",
  dashboardLayouts: "dashboard-layouts",
  goalContributions: "goal-contributions",
  goals: "goals",
  householdApprovals: "household-approvals",
  householdMembers: "household-members",
  households: "households",
  importBatches: "import-batches",
  investments: "investments",
  jobs: "jobs",
  monthlyReviews: "reviews",
  notificationPreferences: "notification-preferences",
  notifications: "notifications",
  passwordResets: "password-resets",
  pushSubscriptions: "push-subscriptions",
  signupRequests: "signup-requests",
  profiles: "profiles",
  receiptBlobs: "receipt-blobs",
  receipts: "receipts",
  reconciliations: "reconciliations",
  recurrenceRuns: "recurrence-runs",
  recurringRules: "recurring-rules",
  reminders: "reminders",
  savedViews: "saved-views",
  sessions: "sessions",
  subscriptions: "subscriptions",
  taxTags: "tax",
  transactions: "transactions",
} as const;

export type CollectionName = (typeof collections)[keyof typeof collections];
export type FinanceDocument = Document & { id?: number; createdAt?: Date; updatedAt?: Date };

export async function getMongoClient(): Promise<MongoClient> {
  if (!globalThis.__financeIntelliMongoClient) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error("MONGODB_URI must be set for the Finance Intelli API");
    }
    const pending = new MongoClient(uri, {
      maxPoolSize: 10,
      minPoolSize: 0,
      maxIdleTimeMS: 30_000,
      serverSelectionTimeoutMS: 10_000,
      retryReads: true,
      retryWrites: true,
    }).connect();
    globalThis.__financeIntelliMongoClient = pending;
  }
  return globalThis.__financeIntelliMongoClient;
}

export async function getDatabase(): Promise<Db> {
  if (databaseOverride) return databaseOverride;
  return (await getMongoClient()).db(databaseName);
}

export async function getCollection<T extends Document = FinanceDocument>(
  name: CollectionName,
): Promise<Collection<T>> {
  return (await getDatabase()).collection<T>(name);
}

export async function allocateIds(
  name: CollectionName,
  count: number,
  session?: ClientSession,
): Promise<number> {
  if (count <= 0) return 0;
  const database = await getDatabase();
  const counters = database.collection<{ _id: string; value: number }>("counters");
  const latestDocument = await database
    .collection(name)
    .find({}, { projection: { id: 1 }, session })
    .sort({ id: -1 })
    .limit(1)
    .next();
  const highestExistingId = typeof latestDocument?.id === "number" ? latestDocument.id : 0;
  const result = await counters.findOneAndUpdate(
    { _id: name },
    [
      {
        $set: {
          value: {
            $add: [
              { $max: [{ $ifNull: ["$value", 0] }, highestExistingId] },
              count,
            ],
          },
        },
      },
    ],
    { upsert: true, returnDocument: "after", session },
  );
  if (!result) throw new Error(`Unable to allocate ids for ${name}`);
  return result.value - count + 1;
}

export async function nextId(name: CollectionName, session?: ClientSession): Promise<number> {
  return allocateIds(name, 1, session);
}

export function withoutMongoId<T extends Document>(document: T | null): Omit<T, "_id"> | null {
  if (!document) return null;
  const { _id: _ignored, ...rest } = document;
  return rest as Omit<T, "_id">;
}

export function withoutMongoIds<T extends Document>(documents: T[]): Array<Omit<T, "_id">> {
  return documents.map((document) => withoutMongoId(document) as Omit<T, "_id">);
}

export async function withMongoTransaction<T>(
  operation: (session: ClientSession) => Promise<T>,
): Promise<T> {
  if (databaseOverride) {
    return operation(undefined as unknown as ClientSession);
  }
  const client = await getMongoClient();
  const session = client.startSession();
  try {
    let value!: T;
    await session.withTransaction(async () => {
      value = await operation(session);
    });
    return value;
  } finally {
    await session.endSession();
  }
}

export async function mongoHealthcheck(): Promise<void> {
  await (await getDatabase()).command({ ping: 1 });
}

