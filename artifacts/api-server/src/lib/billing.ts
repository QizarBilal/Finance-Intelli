import { createHmac, timingSafeEqual } from "node:crypto";
import { collections, getCollection, nextId, withoutMongoId } from "@workspace/db";
import { notifyUser } from "./notifications";

export type PlanTier = "starter" | "pro" | "wealth";
export type BillingInterval = "monthly" | "annual";

export interface PlanDefinition {
  id: PlanTier;
  name: string;
  tagline: string;
  monthlyUsdCents: number;
  annualUsdCents: number;
  monthlyInrPaise: number;
  annualInrPaise: number;
  limits: {
    accounts: number;
    importBatchesPerMonth: number;
    receipts: number;
    bankSyncTokens: number;
    aiInsights: boolean;
    multiCurrencyWealth: boolean;
  };
  features: string[];
}

export const PLANS: Record<PlanTier, PlanDefinition> = {
  starter: {
    id: "starter",
    name: "Starter",
    tagline: "Core personal ledger & manual statement imports",
    monthlyUsdCents: 0,
    annualUsdCents: 0,
    monthlyInrPaise: 0,
    annualInrPaise: 0,
    limits: {
      accounts: 3,
      importBatchesPerMonth: 5,
      receipts: 25,
      bankSyncTokens: 1,
      aiInsights: false,
      multiCurrencyWealth: false,
    },
    features: [
      "Up to 3 connected / manual accounts",
      "5 encrypted CSV / PDF / Excel imports per month",
      "25 receipt uploads with OCR extraction",
      "Real-time budget warnings & low balance alerts",
    ],
  },
  pro: {
    id: "pro",
    name: "Pro",
    tagline: "Unlimited bank sync, encrypted imports & AI cash-flow advisor",
    monthlyUsdCents: 1200,
    annualUsdCents: 10800,
    monthlyInrPaise: 49900,
    annualInrPaise: 479900,
    limits: {
      accounts: 25,
      importBatchesPerMonth: 100,
      receipts: 500,
      bankSyncTokens: 10,
      aiInsights: true,
      multiCurrencyWealth: true,
    },
    features: [
      "Up to 25 accounts & 10 live bank-sync webhook tokens",
      "100 encrypted statement imports/month (Union Bank PDF/XLS/ZIP)",
      "500 S3-backed receipt uploads & AI OCR extraction",
      "Gemini AI Advisor insights & custom categorization rules",
    ],
  },
  wealth: {
    id: "wealth",
    name: "Wealth & Family",
    tagline: "Household workflows, tax tagging & unlimited history",
    monthlyUsdCents: 2900,
    annualUsdCents: 27600,
    monthlyInrPaise: 119900,
    annualInrPaise: 1149900,
    limits: {
      accounts: 100,
      importBatchesPerMonth: 1000,
      receipts: 5000,
      bankSyncTokens: 50,
      aiInsights: true,
      multiCurrencyWealth: true,
    },
    features: [
      "Everything in Pro with family approval workflows",
      "Unlimited tax & investment portfolio tracking",
      "Priority export bundles & net-worth forecasting",
      "Up to 100 accounts and 5,000 archival receipts",
    ],
  },
};

export function getBillingProvidersConfig() {
  return {
    stripe: Boolean(process.env.STRIPE_SECRET_KEY),
    razorpay: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
    stripeWebhookConfigured: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
    razorpayWebhookConfigured: Boolean(process.env.RAZORPAY_WEBHOOK_SECRET),
  };
}

export async function getBillingStatus(profileId: number) {
  const [profiles, billingCol, accountsCol, batchesCol, receiptsCol, tokensCol] = await Promise.all([
    getCollection(collections.profiles),
    getCollection(collections.billingSubscriptions),
    getCollection(collections.accounts),
    getCollection(collections.importBatches),
    getCollection(collections.receipts),
    getCollection(collections.bankSyncTokens),
  ]);

  const profile: any = withoutMongoId(await profiles.findOne({ id: profileId }));
  const subscription: any = withoutMongoId(await billingCol.findOne({ profileId }));
  const planId: PlanTier =
    subscription?.status === "active" && subscription?.plan && subscription.plan in PLANS
      ? subscription.plan
      : profile?.plan && profile.plan in PLANS
        ? profile.plan
        : "starter";

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const [accountsCount, monthlyImportsCount, receiptsCount, bankSyncTokensCount] = await Promise.all([
    accountsCol.countDocuments({ profileId, isArchived: { $ne: true } }),
    batchesCol.countDocuments({ profileId, createdAt: { $gte: monthStart } }),
    receiptsCol.countDocuments({ profileId }),
    tokensCol.countDocuments({ profileId, active: true }),
  ]);

  const plan = PLANS[planId];
  return {
    currentPlan: planId,
    planDetails: plan,
    subscription: subscription ?? {
      profileId,
      plan: planId,
      status: "active",
      provider: null,
      customerId: null,
      subscriptionId: null,
      interval: "monthly",
      currency: profile?.currency ?? "INR",
      currentPeriodEnd: null,
    },
    usage: {
      accounts: { used: accountsCount, limit: plan.limits.accounts },
      importBatchesThisMonth: { used: monthlyImportsCount, limit: plan.limits.importBatchesPerMonth },
      receipts: { used: receiptsCount, limit: plan.limits.receipts },
      bankSyncTokens: { used: bankSyncTokensCount, limit: plan.limits.bankSyncTokens },
    },
    plans: Object.values(PLANS),
    providers: getBillingProvidersConfig(),
  };
}

export function verifyStripeSignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string, toleranceSeconds = 300): boolean {
  if (!signatureHeader || !secret) return false;
  const parts = signatureHeader.split(",").map((p) => p.trim().split("=", 2));
  const timestamp = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!timestamp || signatures.length === 0) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || Math.abs(Math.floor(Date.now() / 1000) - tsNum) > toleranceSeconds) {
    return false;
  }
  const signedPayload = `${timestamp}.${rawBody.toString("utf8")}`;
  const expectedHex = createHmac("sha256", secret).update(signedPayload).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  return signatures.some((sig) => {
    const sigBuf = Buffer.from(sig, "utf8");
    return sigBuf.length === expectedBuf.length && timingSafeEqual(sigBuf, expectedBuf);
  });
}

export function verifyRazorpaySignature(rawBody: Buffer, signatureHeader: string | undefined, secret: string): boolean {
  if (!signatureHeader || !secret) return false;
  const expectedHex = createHmac("sha256", secret).update(rawBody).digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "utf8");
  const actualBuf = Buffer.from(signatureHeader.trim(), "utf8");
  return actualBuf.length === expectedBuf.length && timingSafeEqual(actualBuf, expectedBuf);
}

export async function applySubscriptionUpdate(input: {
  profileId: number;
  plan: PlanTier;
  status: "active" | "past_due" | "canceled";
  provider: "stripe" | "razorpay";
  customerId?: string | null;
  subscriptionId?: string | null;
  interval?: BillingInterval;
  currency?: string;
  currentPeriodEnd?: Date | null;
}) {
  const now = new Date();
  const effectivePlan: PlanTier = input.status === "canceled" ? "starter" : input.plan;
  const [profiles, billingCol] = await Promise.all([
    getCollection(collections.profiles),
    getCollection(collections.billingSubscriptions),
  ]);

  await profiles.updateOne({ id: input.profileId }, { $set: { plan: effectivePlan, updatedAt: now } });

  const existing = await billingCol.findOne({ profileId: input.profileId });
  if (existing) {
    await billingCol.updateOne(
      { profileId: input.profileId },
      {
        $set: {
          plan: effectivePlan,
          status: input.status,
          provider: input.provider,
          ...(input.customerId !== undefined ? { customerId: input.customerId } : {}),
          ...(input.subscriptionId !== undefined ? { subscriptionId: input.subscriptionId } : {}),
          ...(input.interval ? { interval: input.interval } : {}),
          ...(input.currency ? { currency: input.currency } : {}),
          ...(input.currentPeriodEnd !== undefined ? { currentPeriodEnd: input.currentPeriodEnd } : {}),
          updatedAt: now,
        },
      },
    );
  } else {
    await billingCol.insertOne({
      id: await nextId(collections.billingSubscriptions),
      profileId: input.profileId,
      plan: effectivePlan,
      status: input.status,
      provider: input.provider,
      customerId: input.customerId ?? null,
      subscriptionId: input.subscriptionId ?? null,
      interval: input.interval ?? "monthly",
      currency: input.currency ?? "USD",
      currentPeriodEnd: input.currentPeriodEnd ?? null,
      createdAt: now,
      updatedAt: now,
    });
  }

  const label = PLANS[effectivePlan].name;
  const message =
    input.status === "canceled"
      ? "Your subscription has ended and your workspace has returned to the Starter plan."
      : `Your workspace is now active on the ${label} plan via ${input.provider === "stripe" ? "Stripe" : "Razorpay"}.`;
  await notifyUser(input.profileId, `Plan updated: ${label}`, message, "/billing").catch(() => undefined);
}
