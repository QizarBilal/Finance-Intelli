import { Router, type Request } from "express";
import { z } from "zod";
import { collections, getCollection, withoutMongoId } from "@workspace/db";
import { requireAuth } from "../middlewares/auth";
import { writeAudit } from "../lib/audit";
import {
  PLANS,
  applySubscriptionUpdate,
  getBillingProvidersConfig,
  getBillingStatus,
  verifyRazorpaySignature,
  verifyStripeSignature,
  type BillingInterval,
  type PlanTier,
} from "../lib/billing";

const router = Router();

const appBaseUrl = () => (process.env.APP_URL ?? "http://localhost:5173").replace(/\/$/, "");

function resolveStripePriceId(plan: Exclude<PlanTier, "starter">, interval: BillingInterval): string | null {
  const key = `STRIPE_PRICE_${plan.toUpperCase()}_${interval.toUpperCase()}`;
  return process.env[key]?.trim() || null;
}

router.get("/billing/status", requireAuth, async (req, res) => {
  const status = await getBillingStatus(req.user!.userId);
  res.json(status);
});

const CheckoutSchema = z.object({
  plan: z.enum(["pro", "wealth"]),
  interval: z.enum(["monthly", "annual"]).default("monthly"),
  provider: z.enum(["stripe", "razorpay"]).optional(),
  currency: z.enum(["USD", "INR"]).optional(),
});

router.post("/billing/checkout", requireAuth, async (req, res) => {
  const parsed = CheckoutSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid checkout request" });
    return;
  }
  const { plan, interval, currency } = parsed.data;
  const providers = getBillingProvidersConfig();
  const provider =
    parsed.data.provider ??
    (currency === "INR" && providers.razorpay ? "razorpay" : providers.stripe ? "stripe" : providers.razorpay ? "razorpay" : null);

  if (!provider) {
    res.status(503).json({
      error: "No billing provider is configured on this server. Set STRIPE_SECRET_KEY or RAZORPAY_KEY_ID/RAZORPAY_KEY_SECRET.",
    });
    return;
  }

  const profiles = await getCollection(collections.profiles);
  const profile: any = withoutMongoId(await profiles.findOne({ id: req.user!.userId }));
  const planDef = PLANS[plan];

  if (provider === "stripe") {
    const secretKey = process.env.STRIPE_SECRET_KEY;
    if (!secretKey) {
      res.status(503).json({ error: "Stripe is not configured on this server (missing STRIPE_SECRET_KEY)." });
      return;
    }
    const priceId = resolveStripePriceId(plan, interval);
    const amountCents = interval === "annual" ? planDef.annualUsdCents : planDef.monthlyUsdCents;
    const params = new URLSearchParams();
    params.set("mode", "subscription");
    params.set("success_url", `${appBaseUrl()}/billing?status=success&provider=stripe`);
    params.set("cancel_url", `${appBaseUrl()}/billing?status=canceled`);
    params.set("client_reference_id", String(req.user!.userId));
    if (profile?.email) params.set("customer_email", profile.email);
    params.set("metadata[profileId]", String(req.user!.userId));
    params.set("metadata[plan]", plan);
    params.set("metadata[interval]", interval);
    if (priceId) {
      params.set("line_items[0][price]", priceId);
      params.set("line_items[0][quantity]", "1");
    } else {
      params.set("line_items[0][price_data][currency]", "usd");
      params.set("line_items[0][price_data][unit_amount]", String(amountCents));
      params.set("line_items[0][price_data][recurring][interval]", interval === "annual" ? "year" : "month");
      params.set("line_items[0][price_data][product_data][name]", `Finance Intelli ${planDef.name} (${interval})`);
      params.set("line_items[0][quantity]", "1");
    }

    const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
    const payload: any = await stripeRes.json();
    if (!stripeRes.ok || !payload?.url) {
      res.status(502).json({ error: payload?.error?.message ?? "Stripe Checkout session creation failed." });
      return;
    }
    await writeAudit(req, "checkout", "billing", req.user!.userId, null, { provider: "stripe", plan, interval }).catch(() => undefined);
    res.json({ url: payload.url, provider: "stripe", sessionId: payload.id });
    return;
  }

  const rzpKey = process.env.RAZORPAY_KEY_ID;
  const rzpSecret = process.env.RAZORPAY_KEY_SECRET;
  if (!rzpKey || !rzpSecret) {
    res.status(503).json({ error: "Razorpay is not configured on this server (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET)." });
    return;
  }
  const amountPaise = interval === "annual" ? planDef.annualInrPaise : planDef.monthlyInrPaise;
  const authHeader = `Basic ${Buffer.from(`${rzpKey}:${rzpSecret}`).toString("base64")}`;
  const rzpRes = await fetch("https://api.razorpay.com/v1/payment_links", {
    method: "POST",
    headers: { Authorization: authHeader, "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: amountPaise,
      currency: "INR",
      description: `Finance Intelli ${planDef.name} (${interval})`,
      customer: {
        name: profile?.name ?? profile?.username ?? "Finance Intelli User",
        ...(profile?.email ? { email: profile.email } : {}),
      },
      notify: { email: Boolean(profile?.email), sms: false },
      notes: {
        profileId: String(req.user!.userId),
        plan,
        interval,
      },
      callback_url: `${appBaseUrl()}/billing?status=success&provider=razorpay`,
      callback_method: "get",
    }),
  });
  const rzpPayload: any = await rzpRes.json();
  if (!rzpRes.ok || !rzpPayload?.short_url) {
    res.status(502).json({ error: rzpPayload?.error?.description ?? "Razorpay payment link creation failed." });
    return;
  }
  await writeAudit(req, "checkout", "billing", req.user!.userId, null, { provider: "razorpay", plan, interval }).catch(() => undefined);
  res.json({ url: rzpPayload.short_url, provider: "razorpay", linkId: rzpPayload.id });
});

router.post("/billing/portal", requireAuth, async (req, res) => {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    res.status(503).json({ error: "Stripe Customer Portal is unavailable because STRIPE_SECRET_KEY is not configured." });
    return;
  }
  const billingCol = await getCollection(collections.billingSubscriptions);
  const sub: any = withoutMongoId(await billingCol.findOne({ profileId: req.user!.userId }));
  if (!sub?.customerId || sub.provider !== "stripe") {
    res.status(400).json({ error: "No active Stripe customer record found for this account." });
    return;
  }
  const params = new URLSearchParams({
    customer: sub.customerId,
    return_url: `${appBaseUrl()}/billing`,
  });
  const portalRes = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  const payload: any = await portalRes.json();
  if (!portalRes.ok || !payload?.url) {
    res.status(502).json({ error: payload?.error?.message ?? "Unable to create billing portal session." });
    return;
  }
  res.json({ url: payload.url });
});

router.post("/billing/webhooks/stripe", async (req: Request & { rawBody?: Buffer }, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    res.status(503).json({ error: "STRIPE_WEBHOOK_SECRET is not configured." });
    return;
  }
  const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  const signature = req.header("stripe-signature");
  if (!verifyStripeSignature(rawBody, signature, secret)) {
    res.status(400).json({ error: "Invalid Stripe webhook signature." });
    return;
  }

  const event: any = req.body;
  const obj: any = event?.data?.object ?? {};
  const metaPlan: PlanTier = obj?.metadata?.plan === "wealth" ? "wealth" : "pro";
  const interval: BillingInterval = obj?.metadata?.interval === "annual" ? "annual" : "monthly";
  const profileId = Number(obj?.metadata?.profileId ?? obj?.client_reference_id);

  if (event?.type === "checkout.session.completed" && Number.isFinite(profileId) && profileId > 0) {
    await applySubscriptionUpdate({
      profileId,
      plan: metaPlan,
      status: "active",
      provider: "stripe",
      customerId: typeof obj.customer === "string" ? obj.customer : null,
      subscriptionId: typeof obj.subscription === "string" ? obj.subscription : null,
      interval,
      currency: "USD",
    });
  } else if (event?.type === "customer.subscription.updated" || event?.type === "customer.subscription.deleted") {
    const billingCol = await getCollection(collections.billingSubscriptions);
    const matched: any = await billingCol.findOne({
      $or: [
        ...(typeof obj.id === "string" ? [{ subscriptionId: obj.id }] : []),
        ...(typeof obj.customer === "string" ? [{ customerId: obj.customer }] : []),
        ...(Number.isFinite(profileId) && profileId > 0 ? [{ profileId }] : []),
      ],
    });
    if (matched) {
      const canceled = event.type === "customer.subscription.deleted" || obj.status === "canceled";
      await applySubscriptionUpdate({
        profileId: matched.profileId,
        plan: canceled ? "starter" : metaPlan,
        status: canceled ? "canceled" : obj.status === "past_due" ? "past_due" : "active",
        provider: "stripe",
        customerId: typeof obj.customer === "string" ? obj.customer : matched.customerId,
        subscriptionId: typeof obj.id === "string" ? obj.id : matched.subscriptionId,
        currentPeriodEnd: obj.current_period_end ? new Date(obj.current_period_end * 1000) : null,
      });
    }
  }

  res.json({ received: true });
});

router.post("/billing/webhooks/razorpay", async (req: Request & { rawBody?: Buffer }, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    res.status(503).json({ error: "RAZORPAY_WEBHOOK_SECRET is not configured." });
    return;
  }
  const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
  const signature = req.header("x-razorpay-signature");
  if (!verifyRazorpaySignature(rawBody, signature, secret)) {
    res.status(400).json({ error: "Invalid Razorpay webhook signature." });
    return;
  }

  const event: any = req.body;
  const entity = event?.payload?.payment_link?.entity ?? event?.payload?.subscription?.entity ?? event?.payload?.payment?.entity ?? {};
  const notes = entity?.notes ?? {};
  const profileId = Number(notes.profileId);
  const plan: PlanTier = notes.plan === "wealth" ? "wealth" : "pro";
  const interval: BillingInterval = notes.interval === "annual" ? "annual" : "monthly";

  if (Number.isFinite(profileId) && profileId > 0) {
    if (event?.event === "payment_link.paid" || event?.event === "subscription.activated" || event?.event === "subscription.charged") {
      await applySubscriptionUpdate({
        profileId,
        plan,
        status: "active",
        provider: "razorpay",
        subscriptionId: typeof entity.id === "string" ? entity.id : null,
        interval,
        currency: "INR",
      });
    } else if (event?.event === "subscription.cancelled" || event?.event === "subscription.halted") {
      await applySubscriptionUpdate({
        profileId,
        plan: "starter",
        status: "canceled",
        provider: "razorpay",
        subscriptionId: typeof entity.id === "string" ? entity.id : null,
        currency: "INR",
      });
    }
  }

  res.json({ received: true });
});

export default router;
