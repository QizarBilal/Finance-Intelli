import type { ClientSession } from "mongodb";
import { collections, getCollection, nextId } from "@workspace/db";

/**
 * Finds or creates a user-scoped category matching normalizedName and compatible type.
 */
export async function upsertTransactionCategory(
  userId: number,
  name: string,
  transactionType: string,
  incrementUsage: boolean,
  session?: ClientSession,
): Promise<number | null> {
  const trimmedName = name.trim().slice(0, 80);
  if (!trimmedName) return null;
  const categories = await getCollection(collections.categories);
  const normalizedName = trimmedName.toLocaleLowerCase();
  const type = transactionType === "income" ? "income" : "expense";

  const existing = await categories.findOne(
    {
      profileId: userId,
      normalizedName,
      type: { $in: [type, "both"] },
    },
    { session },
  );
  if (existing?.id) {
    await categories.updateOne(
      { id: existing.id },
      {
        $set: { name: trimmedName, updatedAt: new Date() },
        ...(incrementUsage ? { $inc: { usageCount: 1 } } : {}),
      },
      { session },
    );
    return existing.id;
  }

  const now = new Date();
  const category = {
    id: await nextId(collections.categories, session),
    profileId: userId,
    name: trimmedName,
    normalizedName,
    type,
    usageCount: incrementUsage ? 1 : 0,
    color: "#6366f1",
    icon: "Tag",
    createdAt: now,
    updatedAt: now,
  };
  await categories.insertOne(category, { session });
  return category.id;
}
