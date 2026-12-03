import { Router } from "express";
import { createHash, randomBytes } from "node:crypto";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { collections, getCollection, nextId, withoutMongoId, withoutMongoIds } from "@workspace/db";
import { issueSession, requireAuth, revokeSession, rotateSession } from "../middlewares/auth";
import { ensureDefaultAccount } from "../lib/accounts";
import { writeAudit } from "../lib/audit";
import { notifyUser } from "../lib/notifications";
import { logger } from "../lib/logger";
import { SetupProfileBody, LoginBody, UpdateProfileBody, ChangePasswordBody } from "@workspace/api-zod";

const router = Router();
const authLimiter = rateLimit({
  windowMs: 900_000,
  limit: 20,
  skipSuccessfulRequests: true,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many authentication attempts. Please wait before retrying." },
});
const signupLimiter = rateLimit({
  windowMs: 900_000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many signup attempts. Please wait before trying again." },
});

const getSignupMode = () => (process.env.SIGNUP_MODE === "approval" ? "approval" : "open");
const getOwnerEmail = () => process.env.OWNER_EMAIL?.trim() || null;
const getAppBaseUrl = () => (process.env.APP_URL ?? "http://localhost:5173").replace(/\/$/, "");

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: "₹",
  USD: "$",
  EUR: "€",
  GBP: "£",
  AED: "د.إ",
  SGD: "S$",
  CAD: "CA$",
  AUD: "A$",
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]!));

const profileResponse = (p: any) => ({
  id: p.id,
  username: p.username,
  email: p.email ?? null,
  name: p.name,
  plan: p.plan ?? "starter",
  occupation: p.occupation ?? null,
  jobStatus: p.jobStatus ?? null,
  incomeType: p.incomeType ?? null,
  country: p.country ?? null,
  state: p.state ?? null,
  currency: p.currency ?? "INR",
  currencySymbol: p.currencySymbol ?? "₹",
  theme: p.theme ?? "obsidian",
  weekStarts: p.weekStarts ?? "monday",
  salaryFrequency: p.salaryFrequency ?? null,
  timezone: p.timezone ?? "UTC",
  locale: p.locale ?? "en-IN",
  photo: p.photo ?? null,
  createdAt: new Date(p.createdAt).toISOString(),
});

async function sendEmail(to: string, subject: string, html: string, required = true) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) {
    if (required) {
      throw new Error("Transactional email is not configured (RESEND_API_KEY and RESEND_FROM_EMAIL are required).");
    }
    return false;
  }
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  if (!response.ok) {
    if (required) throw new Error("Email delivery failed.");
    return false;
  }
  return true;
}

async function ensureAuthIndexes() {
  const profiles = await getCollection(collections.profiles);
  const requests = await getCollection(collections.signupRequests);
  const resets = await getCollection(collections.passwordResets);
  await Promise.all([
    profiles.createIndex({ username: 1 }, { unique: true, name: "profile_username_unique" }),
    profiles.createIndex(
      { email: 1 },
      { unique: true, partialFilterExpression: { email: { $type: "string" } }, name: "profile_email_unique" },
    ),
    requests.createIndex(
      { username: 1 },
      { unique: true, partialFilterExpression: { status: "pending" }, name: "pending_username_unique" },
    ),
    requests.createIndex(
      { email: 1 },
      { unique: true, partialFilterExpression: { status: "pending" }, name: "pending_email_unique" },
    ),
    requests.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "expired_signup_cleanup" }),
    resets.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0, name: "expired_reset_cleanup" }),
  ]);
}

function validateStrongPassword(password: string): string | null {
  if (password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return "Use a password with at least 10 characters, including a letter and a number.";
  }
  return null;
}

async function provisionUserAccount(input: {
  username: string;
  email: string;
  passwordHash: string;
  name: string;
  occupation?: string | null;
  jobStatus?: string | null;
  incomeType?: string | null;
  country?: string | null;
  state?: string | null;
  currency?: string | null;
  currencySymbol?: string | null;
  theme?: string | null;
  weekStarts?: string | null;
  salaryFrequency?: string | null;
  timezone?: string | null;
  locale?: string | null;
}) {
  const now = new Date();
  const currency = input.currency ?? "INR";
  const currencySymbol = input.currencySymbol ?? CURRENCY_SYMBOLS[currency] ?? "₹";
  const profiles = await getCollection(collections.profiles);
  const billing = await getCollection(collections.billingSubscriptions);
  const profile: any = {
    id: await nextId(collections.profiles),
    username: input.username,
    email: input.email,
    passwordHash: input.passwordHash,
    name: input.name,
    plan: "starter",
    occupation: input.occupation ?? null,
    jobStatus: input.jobStatus ?? null,
    incomeType: input.incomeType ?? null,
    country: input.country ?? null,
    state: input.state ?? null,
    currency,
    currencySymbol,
    theme: input.theme ?? "obsidian",
    weekStarts: input.weekStarts ?? "monday",
    salaryFrequency: input.salaryFrequency ?? null,
    timezone: input.timezone ?? "UTC",
    locale: input.locale ?? "en-IN",
    photo: null,
    setupCompleted: true,
    failedLoginCount: 0,
    lockedUntil: null,
    createdAt: now,
    updatedAt: now,
  };
  await profiles.insertOne(profile);
  await ensureDefaultAccount(profile.id, currency);
  await billing.insertOne({
    id: await nextId(collections.billingSubscriptions),
    profileId: profile.id,
    plan: "starter",
    status: "active",
    provider: null,
    customerId: null,
    subscriptionId: null,
    interval: "monthly",
    currency,
    currentPeriodEnd: null,
    createdAt: now,
    updatedAt: now,
  });
  return profile;
}

router.get("/auth/check", async (_req, res) => {
  res.json({
    exists: true,
    signupMode: getSignupMode(),
    emailConfigured: Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL),
  });
});

router.post("/auth/setup", authLimiter, async (_req, res) =>
  res.status(410).json({ error: "Direct setup is retired. Use /api/auth/register or /api/auth/signup-requests." }),
);

const RegisterSchema = SetupProfileBody.extend({
  name: z.string().trim().min(1).max(100),
  username: z.string().trim().min(3).max(32).regex(/^[a-zA-Z0-9._-]+$/),
  password: z.string().min(10).max(128),
  email: z.string().trim().email().max(254),
});

router.post("/auth/register", signupLimiter, async (req, res) => {
  if (getSignupMode() === "approval") {
    res.status(403).json({ error: "Self-serve registration is disabled. Submit a signup request for owner approval." });
    return;
  }
  const parsed = RegisterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? parsed.error.message });
    return;
  }
  const data = parsed.data;
  const passwordError = validateStrongPassword(data.password);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }
  const normalizedEmail = data.email.trim().toLowerCase();
  const username = data.username.trim().toLowerCase();
  await ensureAuthIndexes();

  const profiles = await getCollection(collections.profiles);
  const existing = await profiles.findOne({ $or: [{ username }, { email: normalizedEmail }] });
  if (existing) {
    res.status(409).json({ error: "An account with that username or email already exists." });
    return;
  }

  let profile: any;
  try {
    profile = await provisionUserAccount({
      username,
      email: normalizedEmail,
      passwordHash: await bcrypt.hash(data.password, 12),
      name: data.name,
      occupation: data.occupation ?? null,
      jobStatus: data.jobStatus ?? null,
      incomeType: data.incomeType ?? null,
      country: data.country ?? null,
      state: data.state ?? null,
      currency: data.currency ?? "INR",
      currencySymbol: data.currencySymbol ?? null,
      theme: data.theme ?? "obsidian",
      weekStarts: data.weekStarts ?? "monday",
      salaryFrequency: data.salaryFrequency ?? null,
    });
  } catch (error: any) {
    if (error?.code === 11000) {
      res.status(409).json({ error: "An account with that username or email already exists." });
      return;
    }
    throw error;
  }

  await issueSession(req, res, profile, true);
  try {
    await writeAudit(req, "register", "profile", profile.id, null, { username, email: normalizedEmail, plan: "starter" });
  } catch { /* non-blocking */ }
  try {
    await notifyUser(
      profile.id,
      "Welcome to Finance Intelli",
      "Your workspace and primary account are ready. Import a statement or record your first transaction to begin.",
      "/accounts",
    );
  } catch { /* non-blocking */ }
  try {
    await sendEmail(
      normalizedEmail,
      "Welcome to Finance Intelli",
      `<h2>Welcome, ${escapeHtml(profile.name)}</h2><p>Your Finance Intelli workspace is live on the Starter plan. Sign in anytime at <a href="${getAppBaseUrl()}/login">${getAppBaseUrl()}</a>.</p>`,
      false,
    );
  } catch { /* email optional on self-serve signup */ }

  res.status(201).json({ token: "cookie-session", profile: profileResponse(profile) });
});

router.post("/auth/signup-requests", signupLimiter, async (req, res) => {
  const parsed = RegisterSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const data: any = parsed.data;
  const normalizedEmail = data.email.trim().toLowerCase();
  const username = data.username.trim().toLowerCase();
  const passwordError = validateStrongPassword(data.password);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }
  if (getSignupMode() === "approval" && !getOwnerEmail()) {
    res.status(503).json({ error: "OWNER_EMAIL is not configured on this server for approval-mode signups." });
    return;
  }

  await ensureAuthIndexes();
  const profiles = await getCollection(collections.profiles);
  const requests = await getCollection(collections.signupRequests);
  await requests.updateMany(
    { status: "pending", expiresAt: { $lte: new Date() } },
    { $set: { status: "expired", passwordHash: null, emailVerificationTokenHash: null, approvalTokenHash: null, rejectionTokenHash: null, updatedAt: new Date() } },
  );

  const genericResponse = { message: "If the details can be registered, check your email for a confirmation link." };
  if (await profiles.findOne({ $or: [{ username }, { email: normalizedEmail }] })) {
    res.status(202).json(genericResponse);
    return;
  }
  if (await requests.findOne({ status: "pending", $or: [{ username }, { email: normalizedEmail }] })) {
    res.status(202).json(genericResponse);
    return;
  }

  const verifyToken = randomBytes(32).toString("base64url");
  const now = new Date();
  const request: any = {
    id: await nextId(collections.signupRequests),
    name: data.name,
    username,
    email: normalizedEmail,
    passwordHash: await bcrypt.hash(data.password, 12),
    occupation: data.occupation ?? null,
    jobStatus: data.jobStatus ?? null,
    incomeType: data.incomeType ?? null,
    country: data.country ?? null,
    state: data.state ?? null,
    currency: data.currency ?? "INR",
    currencySymbol: data.currencySymbol ?? "₹",
    theme: data.theme ?? "obsidian",
    weekStarts: data.weekStarts ?? "monday",
    salaryFrequency: data.salaryFrequency ?? null,
    status: "pending",
    emailVerified: false,
    emailVerificationTokenHash: hashToken(verifyToken),
    approvalTokenHash: null,
    rejectionTokenHash: null,
    expiresAt: new Date(now.getTime() + 48 * 60 * 60_000),
    createdAt: now,
    updatedAt: now,
  };
  try {
    await requests.insertOne(request);
  } catch (error: any) {
    if (error?.code === 11000) {
      res.status(202).json(genericResponse);
      return;
    }
    throw error;
  }

  try {
    const base = getAppBaseUrl();
    const verifyUrl = `${base}/approval?decision=verify&token=${verifyToken}`;
    await sendEmail(
      normalizedEmail,
      "Confirm your Finance Intelli signup request",
      `<h2>Confirm your email</h2><p>Hello ${escapeHtml(data.name)}, confirm this address to continue your registration.</p><p><a href="${verifyUrl}">Confirm email</a></p><p>This one-use link expires in 48 hours.</p>`,
      true,
    );
  } catch (error) {
    await requests.deleteOne({ id: request.id, status: "pending" });
    res.status(503).json({ error: error instanceof Error ? error.message : "Signup confirmation email could not be delivered." });
    return;
  }

  try {
    await writeAudit(req, "submit", "signup-request", request.id, null, { username, email: normalizedEmail, status: "pending" });
  } catch { /* non-blocking */ }
  res.status(202).json({
    message:
      getSignupMode() === "approval"
        ? "Signup request submitted. The account will be created after owner approval."
        : "Confirmation link sent. Open your email to activate your account.",
  });
});

router.post("/auth/signup-requests/verify/:token", signupLimiter, async (req, res) => {
  const token = String(req.params.token ?? "");
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) {
    res.status(400).json({ error: "Invalid email confirmation link." });
    return;
  }
  const requests = await getCollection(collections.signupRequests);
  const now = new Date();
  const hash = hashToken(token);
  const request: any = await requests.findOne({
    emailVerificationTokenHash: hash,
    status: "pending",
    emailVerified: false,
    expiresAt: { $gt: now },
  });
  if (!request) {
    res.status(410).json({ error: "This confirmation link has expired or has already been used." });
    return;
  }

  if (getSignupMode() === "open") {
    const profiles = await getCollection(collections.profiles);
    if (await profiles.findOne({ $or: [{ username: request.username }, { email: request.email }] })) {
      res.status(409).json({ error: "That username or email is already in use." });
      return;
    }
    const claimed = await requests.updateOne(
      { id: request.id, status: "pending", emailVerificationTokenHash: hash },
      { $set: { status: "approved", emailVerified: true, emailVerificationTokenHash: null, decidedAt: now, updatedAt: now } },
    );
    if (!claimed.modifiedCount) {
      res.status(410).json({ error: "This confirmation link has already been used." });
      return;
    }
    const profile = await provisionUserAccount(request);
    await requests.updateOne({ id: request.id }, { $set: { passwordHash: null, updatedAt: new Date() } });
    await notifyUser(profile.id, "Email verified", "Your Finance Intelli account is now active.", "/command").catch(() => undefined);
    res.json({ status: "approved", message: "Email confirmed and your account is now ready. You can sign in." });
    return;
  }

  const ownerEmail = getOwnerEmail();
  if (!ownerEmail) {
    res.status(503).json({ error: "OWNER_EMAIL is not configured on this server." });
    return;
  }
  const processing = await requests.updateOne(
    { id: request.id, status: "pending", emailVerified: false, emailVerificationTokenHash: hash },
    { $set: { emailVerified: "processing", updatedAt: now } },
  );
  if (!processing.modifiedCount) {
    res.status(410).json({ error: "This confirmation link has already been used." });
    return;
  }
  const approveToken = randomBytes(32).toString("base64url");
  const rejectToken = randomBytes(32).toString("base64url");
  const base = getAppBaseUrl();
  try {
    await sendEmail(
      ownerEmail,
      `Finance Intelli signup request: ${request.name}`,
      `<h2>New Finance Intelli signup request</h2><p><b>Name:</b> ${escapeHtml(request.name)}</p><p><b>Email:</b> ${escapeHtml(request.email)}</p><p><b>Username:</b> ${escapeHtml(request.username)}</p><p><a href="${base}/approval?decision=approve&token=${approveToken}">Review and approve</a></p><p><a href="${base}/approval?decision=reject&token=${rejectToken}">Review and reject</a></p>`,
      true,
    );
  } catch {
    await requests.updateOne(
      { id: request.id, status: "pending", emailVerified: "processing" },
      { $set: { emailVerified: false, updatedAt: new Date() } },
    );
    res.status(503).json({ error: "The owner approval email could not be sent. Please try again later." });
    return;
  }
  const claimed = await requests.updateOne(
    { id: request.id, status: "pending", emailVerified: "processing", emailVerificationTokenHash: hash },
    {
      $set: {
        emailVerified: true,
        emailVerificationTokenHash: null,
        approvalTokenHash: hashToken(approveToken),
        rejectionTokenHash: hashToken(rejectToken),
        updatedAt: now,
      },
    },
  );
  if (!claimed.modifiedCount) {
    res.status(410).json({ error: "This confirmation link has already been used." });
    return;
  }
  res.json({ status: "verified", message: "Email confirmed. The owner has been sent your signup request for approval." });
});

router.post("/auth/signup-requests/:token/:decision", authLimiter, async (req, res) => {
  const token = String(req.params.token ?? "");
  const decision = String(req.params.decision);
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token) || !["approve", "reject"].includes(decision)) {
    res.status(400).json({ error: "Invalid approval link." });
    return;
  }
  const requests = await getCollection(collections.signupRequests);
  const key = decision === "approve" ? "approvalTokenHash" : "rejectionTokenHash";
  const now = new Date();
  const request: any = await requests.findOne({ [key]: hashToken(token), status: "pending", expiresAt: { $gt: now } });
  if (!request) {
    res.status(410).json({ error: "This approval link has expired or has already been used." });
    return;
  }
  if (decision === "reject") {
    await requests.updateOne(
      { id: request.id, status: "pending" },
      { $set: { status: "rejected", passwordHash: null, emailVerificationTokenHash: null, approvalTokenHash: null, rejectionTokenHash: null, decidedAt: now, updatedAt: now } },
    );
    await writeAudit(req, "reject", "signup-request", request.id, null, { username: request.username, email: request.email }).catch(() => undefined);
    await sendEmail(
      request.email,
      "Finance Intelli signup request update",
      `<h2>Your request was not approved</h2><p>Your signup request was reviewed and was not approved.</p>`,
      false,
    ).catch(() => undefined);
    res.json({ status: "rejected", message: "Signup request rejected." });
    return;
  }
  const profiles = await getCollection(collections.profiles);
  if (await profiles.findOne({ $or: [{ username: request.username }, { email: request.email }] })) {
    res.status(409).json({ error: "That username or email is now in use." });
    return;
  }
  const claimed = await requests.updateOne(
    { id: request.id, status: "pending", [key]: hashToken(token), expiresAt: { $gt: now } },
    { $set: { status: "approved", emailVerificationTokenHash: null, approvalTokenHash: null, rejectionTokenHash: null, decidedAt: now, updatedAt: now } },
  );
  if (!claimed.modifiedCount) {
    res.status(410).json({ error: "This approval link has already been used." });
    return;
  }
  const profile = await provisionUserAccount(request);
  await requests.updateOne({ id: request.id }, { $set: { passwordHash: null, updatedAt: new Date() } });
  await writeAudit(req, "approve", "signup-request", request.id, null, { username: profile.username, email: profile.email, profileId: profile.id }).catch(() => undefined);
  await notifyUser(profile.id, "Your account is approved", "Your Finance Intelli account is ready. Sign in to get started.", "/command").catch(() => undefined);
  await sendEmail(
    profile.email,
    "Your Finance Intelli account is ready",
    `<h2>Your account is approved</h2><p>Your account has been created. You can now sign in with your chosen username or email.</p>`,
    false,
  ).catch(() => undefined);
  res.json({ status: "approved", message: "The account has been created. The user can now sign in." });
});

router.post("/auth/forgot-password", authLimiter, async (req, res) => {
  const parsed = z.object({ email: z.string().trim().min(3).max(254) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Please enter a valid email address or username." });
    return;
  }
  const identifier = parsed.data.email.trim().toLowerCase();
  await ensureAuthIndexes();

  const profiles = await getCollection(collections.profiles);
  const profile: any = await profiles.findOne({ $or: [{ email: identifier }, { username: identifier }] });
  const genericMessage = "If an account matches that address, a password reset link has been sent.";

  if (!profile || !profile.email) {
    res.status(202).json({ message: genericMessage });
    return;
  }

  const resets = await getCollection(collections.passwordResets);
  const now = new Date();
  await resets.updateMany(
    { profileId: profile.id, usedAt: null },
    { $set: { usedAt: now, updatedAt: now } },
  );

  const rawToken = randomBytes(32).toString("base64url");
  const resetDoc = {
    id: await nextId(collections.passwordResets),
    profileId: profile.id,
    email: profile.email,
    tokenHash: hashToken(rawToken),
    usedAt: null,
    expiresAt: new Date(now.getTime() + 30 * 60_000),
    createdAt: now,
    updatedAt: now,
  };
  await resets.insertOne(resetDoc);

  const resetUrl = `${getAppBaseUrl()}/reset-password?token=${rawToken}`;
  const isProd = process.env.NODE_ENV === "production";
  try {
    const sent = await sendEmail(
      profile.email,
      "Reset your Finance Intelli password",
      `<h2>Password reset requested</h2><p>Hello ${escapeHtml(profile.name ?? profile.username)}, click the link below within 30 minutes to choose a new password:</p><p><a href="${resetUrl}">Reset Password</a></p><p>If you did not request this, you can safely ignore this email.</p>`,
      isProd,
    );
    if (!sent && process.env.NODE_ENV !== "production") {
      logger.info({ username: profile.username, resetPath: `/reset-password?token=${rawToken}` }, "Password reset generated (email provider not configured)");
    }
  } catch (error) {
    await resets.deleteOne({ id: resetDoc.id });
    res.status(503).json({ error: error instanceof Error ? error.message : "Unable to deliver password reset email." });
    return;
  }

  await writeAudit(req, "forgot_password", "profile", profile.id).catch(() => undefined);
  res.status(202).json({ message: genericMessage });
});

router.post("/auth/reset-password", authLimiter, async (req, res) => {
  const parsed = z
    .object({
      token: z.string().trim().min(20).max(120),
      newPassword: z.string().min(10).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid password reset request." });
    return;
  }
  const passwordError = validateStrongPassword(parsed.data.newPassword);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }

  const resets = await getCollection(collections.passwordResets);
  const now = new Date();
  const tokenHash = hashToken(parsed.data.token);
  const resetDoc: any = await resets.findOneAndUpdate(
    { tokenHash, usedAt: null, expiresAt: { $gt: now } },
    { $set: { usedAt: now, updatedAt: now } },
    { returnDocument: "after" },
  );
  if (!resetDoc) {
    res.status(410).json({ error: "This password reset link is invalid, expired, or has already been used." });
    return;
  }

  const profiles = await getCollection(collections.profiles);
  const sessions = await getCollection(collections.sessions);
  await profiles.updateOne(
    { id: resetDoc.profileId },
    { $set: { passwordHash: await bcrypt.hash(parsed.data.newPassword, 12), failedLoginCount: 0, lockedUntil: null, updatedAt: now } },
  );
  await sessions.updateMany({ profileId: resetDoc.profileId, revokedAt: null }, { $set: { revokedAt: now, updatedAt: now } });
  await notifyUser(
    resetDoc.profileId,
    "Password reset completed",
    "Your account password was reset and all previous sessions were signed out.",
    "/settings",
  ).catch(() => undefined);
  await writeAudit(req, "reset_password", "profile", resetDoc.profileId).catch(() => undefined);
  res.json({ message: "Password has been reset successfully. You can now sign in." });
});

router.post("/auth/login", authLimiter, async (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const identifier = parsed.data.username.trim().toLowerCase();
  const profiles = await getCollection(collections.profiles);
  const profile: any = withoutMongoId(
    await profiles.findOne({ $or: [{ username: identifier }, { email: identifier }] }),
  );
  if (!profile || (profile.lockedUntil && new Date(profile.lockedUntil) > new Date())) {
    await bcrypt.compare(parsed.data.password, "$2b$12$wrr4AiR78lM1kfeBavt8EuMkFiwQfGgK5u8oNO9hFYRVohNrwlhpS");
    res.status(401).json({ error: "Invalid username or password" });
    return;
  }
  if (!(await bcrypt.compare(parsed.data.password, profile.passwordHash))) {
    const failures = (profile.failedLoginCount ?? 0) + 1;
    await profiles.updateOne(
      { id: profile.id },
      {
        $set: {
          failedLoginCount: failures,
          lockedUntil: failures >= 5 ? new Date(Date.now() + Math.min(30, 2 ** (failures - 5)) * 60000) : null,
          updatedAt: new Date(),
        },
      },
    );
    res.status(401).json({ error: "Invalid username or password" });
    return;
  }
  await profiles.updateOne({ id: profile.id }, { $set: { failedLoginCount: 0, lockedUntil: null, updatedAt: new Date() } });
  await issueSession(req, res, profile, parsed.data.rememberMe ?? true);
  await writeAudit(req, "login", "session", null, null, { username: profile.username }).catch(() => undefined);
  res.json({ token: "cookie-session", profile: profileResponse(profile) });
});

router.post("/auth/logout", async (req, res) => {
  await revokeSession(req, res);
  res.json({ message: "Logged out successfully" });
});

router.post("/auth/refresh", async (req, res) => {
  const payload = await rotateSession(req, res);
  if (!payload) {
    res.status(401).json({ error: "Session expired" });
    return;
  }
  res.json({ ok: true });
});

router.get("/auth/sessions", requireAuth, async (req, res) => {
  const c = await getCollection(collections.sessions);
  const rows: any[] = withoutMongoIds(await c.find({ profileId: req.user!.userId, revokedAt: null }).sort({ createdAt: 1 }).toArray());
  res.json(rows.map(({ tokenHash: _ignored, ...s }) => ({ ...s, current: s.id === req.user!.sessionId })));
});

router.delete("/auth/sessions/:id", requireAuth, async (req, res) => {
  const c = await getCollection(collections.sessions);
  const session = await c.findOneAndUpdate(
    { id: Number(req.params.id), profileId: req.user!.userId },
    { $set: { revokedAt: new Date(), updatedAt: new Date() } },
    { returnDocument: "after" },
  );
  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  await writeAudit(req, "revoke", "session", Number(req.params.id)).catch(() => undefined);
  res.sendStatus(204);
});

router.get("/auth/me", requireAuth, async (req, res) => {
  const c = await getCollection(collections.profiles);
  const p = withoutMongoId(await c.findOne({ id: req.user!.userId }));
  if (!p) {
    res.status(401).json({ error: "Profile not found" });
    return;
  }
  res.json(profileResponse(p));
});

router.patch("/auth/profile", requireAuth, async (req, res) => {
  const parsed = UpdateProfileBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const updates: any = { updatedAt: new Date() };
  for (const k of ["name", "occupation", "jobStatus", "incomeType", "country", "state", "currency", "currencySymbol", "theme", "weekStarts", "salaryFrequency", "photo"] as const) {
    if (parsed.data[k] != null) updates[k] = parsed.data[k];
  }
  if (typeof req.body.timezone === "string") {
    try {
      Intl.DateTimeFormat(undefined, { timeZone: req.body.timezone });
      updates.timezone = req.body.timezone;
    } catch {
      res.status(400).json({ error: "Invalid IANA time zone" });
      return;
    }
  }
  if (typeof req.body.locale === "string") updates.locale = req.body.locale.slice(0, 20);
  const c = await getCollection(collections.profiles);
  const p = withoutMongoId(await c.findOneAndUpdate({ id: req.user!.userId }, { $set: updates }, { returnDocument: "after" }));
  res.json(profileResponse(p));
});

router.patch("/auth/password", authLimiter, requireAuth, async (req, res) => {
  const parsed = ChangePasswordBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const passwordError = validateStrongPassword(parsed.data.newPassword);
  if (passwordError) {
    res.status(400).json({ error: passwordError });
    return;
  }
  const profiles = await getCollection(collections.profiles);
  const p: any = withoutMongoId(await profiles.findOne({ id: req.user!.userId }));
  if (!p || !(await bcrypt.compare(parsed.data.currentPassword, p.passwordHash))) {
    res.status(400).json({ error: "Current password is incorrect" });
    return;
  }
  await profiles.updateOne(
    { id: p.id },
    { $set: { passwordHash: await bcrypt.hash(parsed.data.newPassword, 12), updatedAt: new Date() } },
  );
  const sessions = await getCollection(collections.sessions);
  await sessions.updateMany({ profileId: p.id }, { $set: { revokedAt: new Date(), updatedAt: new Date() } });
  await issueSession(req, res, p, true);
  await notifyUser(p.id, "Password updated", "Your Finance Intelli account password was changed.", "/settings").catch(() => undefined);
  await writeAudit(req, "change_password", "profile", p.id).catch(() => undefined);
  res.json({ message: "Password changed successfully" });
});

export default router;
