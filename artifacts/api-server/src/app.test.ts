import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import test, { after, before, beforeEach } from "node:test";
import type { Db } from "mongodb";

process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "test-session-secret-for-finance-intelli-integration-suite";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_stripe_secret";
process.env.RAZORPAY_WEBHOOK_SECRET = "whsec_test_razorpay_secret";
process.env.SIGNUP_MODE = "open";

import { collections, setDatabaseOverrideForTesting } from "@workspace/db";
import app from "./app";

type Doc = Record<string, any>;

function matchesFilter(doc: Doc, filter: Doc = {}): boolean {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === "$or" && Array.isArray(cond)) {
      if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (key === "$and" && Array.isArray(cond)) {
      if (!cond.every((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    const val = key.includes(".")
      ? key.split(".").reduce<any>((acc, part) => (acc == null ? undefined : acc[part]), doc)
      : doc[key];

    if (cond && typeof cond === "object" && !Array.isArray(cond) && !(cond instanceof Date) && !(cond instanceof RegExp)) {
      for (const [op, opVal] of Object.entries(cond)) {
        if (op === "$in" && Array.isArray(opVal)) {
          const ok = opVal.some((item) => (item === undefined ? val === undefined || val === null : val === item));
          if (!ok) return false;
        } else if (op === "$nin" && Array.isArray(opVal)) {
          if (opVal.includes(val)) return false;
        } else if (op === "$ne") {
          if (val === opVal) return false;
        } else if (op === "$gt") {
          if (!(val != null && (val instanceof Date || opVal instanceof Date ? new Date(val).getTime() > new Date(opVal as any).getTime() : (val as any) > (opVal as any)))) {
            return false;
          }
        } else if (op === "$gte") {
          if (!(val != null && (val instanceof Date || opVal instanceof Date ? new Date(val).getTime() >= new Date(opVal as any).getTime() : (val as any) >= (opVal as any)))) {
            return false;
          }
        } else if (op === "$lt") {
          if (!(val != null && (val instanceof Date || opVal instanceof Date ? new Date(val).getTime() < new Date(opVal as any).getTime() : (val as any) < (opVal as any)))) {
            return false;
          }
        } else if (op === "$lte") {
          if (!(val != null && (val instanceof Date || opVal instanceof Date ? new Date(val).getTime() <= new Date(opVal as any).getTime() : (val as any) <= (opVal as any)))) {
            return false;
          }
        } else if (op === "$regex") {
          const rx = opVal instanceof RegExp ? opVal : new RegExp(String(opVal), (cond as any).$options ?? "");
          if (typeof val !== "string" || !rx.test(val)) return false;
        } else if (op === "$options") {
          /* handled with $regex */
        }
      }
    } else if (cond instanceof RegExp) {
      if (typeof val !== "string" || !cond.test(val)) return false;
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

function applyUpdate(doc: Doc, update: Doc, isInsert = false): Doc {
  const next = { ...doc };
  if (Array.isArray(update)) {
    // Handles counters.findOneAndUpdate aggregation pipeline
    for (const stage of update) {
      if (stage.$set?.value?.$add) {
        const currentVal = Number(next.value ?? 0);
        const maxTerm = stage.$set.value.$add[0]?.$max;
        const maxVal = Array.isArray(maxTerm)
          ? Math.max(currentVal, ...maxTerm.map((t: any) => (typeof t === "number" ? t : 0)))
          : currentVal;
        const count = Number(stage.$set.value.$add[1] ?? 1);
        next.value = maxVal + count;
      }
    }
    return next;
  }
  if (update.$set) Object.assign(next, update.$set);
  if (isInsert && update.$setOnInsert) Object.assign(next, update.$setOnInsert);
  if (update.$inc) {
    for (const [k, delta] of Object.entries(update.$inc)) {
      next[k] = Number(next[k] ?? 0) + Number(delta);
    }
  }
  return next;
}

function createMemoryDb() {
  const stores = new Map<string, Doc[]>();
  const getStore = (name: string) => {
    let arr = stores.get(name);
    if (!arr) {
      arr = [];
      stores.set(name, arr);
    }
    return arr;
  };

  const makeCollection = (name: string): any => {
    const store = getStore(name);
    return {
      async createIndex() {
        return `${name}_idx`;
      },
      async insertOne(doc: Doc) {
        const copy = structuredClone(doc);
        if (!copy._id) copy._id = `${name}_${store.length + 1}_${Math.random()}`;
        store.push(copy);
        return { insertedId: copy._id };
      },
      async insertMany(docs: Doc[]) {
        for (const doc of docs) await this.insertOne(doc);
        return { insertedCount: docs.length };
      },
      async countDocuments(filter: Doc = {}) {
        return store.filter((d) => matchesFilter(d, filter)).length;
      },
      async findOne(filter: Doc = {}, options: { sort?: Record<string, 1 | -1>; projection?: Record<string, 0 | 1> } = {}) {
        const matched = store.filter((d) => matchesFilter(d, filter));
        if (options.sort) {
          const [[k, dir]] = Object.entries(options.sort);
          matched.sort((a, b) => (a[k] < b[k] ? -dir : a[k] > b[k] ? dir : 0));
        }
        return matched[0] ? structuredClone(matched[0]) : null;
      },
      find(filter: Doc = {}) {
        let sortSpec: Record<string, 1 | -1> | null = null;
        let skipCount = 0;
        let limitCount = Infinity;
        let projectionSpec: Record<string, 0 | 1> | null = null;
        const exec = () => {
          let rows = store.filter((d) => matchesFilter(d, filter)).map((d) => structuredClone(d));
          if (sortSpec) {
            const entries = Object.entries(sortSpec);
            rows.sort((a, b) => {
              for (const [k, dir] of entries) {
                const av = a[k] instanceof Date ? a[k].getTime() : a[k];
                const bv = b[k] instanceof Date ? b[k].getTime() : b[k];
                if (av < bv) return -dir;
                if (av > bv) return dir;
              }
              return 0;
            });
          }
          if (skipCount) rows = rows.slice(skipCount);
          if (Number.isFinite(limitCount)) rows = rows.slice(0, limitCount);
          if (projectionSpec) {
            const keys = Object.keys(projectionSpec).filter((k) => projectionSpec![k] === 1);
            if (keys.length) {
              rows = rows.map((r) => {
                const out: Doc = {};
                for (const k of keys) out[k] = r[k];
                return out;
              });
            }
          }
          return rows;
        };
        const cursor: any = {
          project(spec: Record<string, 0 | 1>) {
            projectionSpec = spec;
            return cursor;
          },
          sort(spec: Record<string, 1 | -1>) {
            sortSpec = spec;
            return cursor;
          },
          skip(n: number) {
            skipCount = n;
            return cursor;
          },
          limit(n: number) {
            limitCount = n;
            return cursor;
          },
          async toArray() {
            return exec();
          },
          async next() {
            return exec()[0] ?? null;
          },
        };
        return cursor;
      },
      async updateOne(filter: Doc, update: Doc, options: { upsert?: boolean } = {}) {
        const idx = store.findIndex((d) => matchesFilter(d, filter));
        if (idx === -1) {
          if (!options.upsert) return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 };
          const seed = { ...filter };
          const created = applyUpdate(seed, update, true);
          await this.insertOne(created);
          return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
        }
        store[idx] = applyUpdate(store[idx], update, false);
        return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 };
      },
      async updateMany(filter: Doc, update: Doc) {
        let modifiedCount = 0;
        for (let i = 0; i < store.length; i++) {
          if (matchesFilter(store[i], filter)) {
            store[i] = applyUpdate(store[i], update, false);
            modifiedCount++;
          }
        }
        return { matchedCount: modifiedCount, modifiedCount };
      },
      async findOneAndUpdate(filter: Doc, update: Doc, options: { upsert?: boolean; returnDocument?: "before" | "after" } = {}) {
        const idx = store.findIndex((d) => matchesFilter(d, filter));
        if (idx === -1) {
          if (!options.upsert) return null;
          const seed = { ...filter };
          const created = applyUpdate(seed, update, true);
          await this.insertOne(created);
          return options.returnDocument === "before" ? null : structuredClone(created);
        }
        const beforeDoc = structuredClone(store[idx]);
        store[idx] = applyUpdate(store[idx], update, false);
        return options.returnDocument === "before" ? beforeDoc : structuredClone(store[idx]);
      },
      async findOneAndDelete(filter: Doc) {
        const idx = store.findIndex((d) => matchesFilter(d, filter));
        if (idx === -1) return null;
        const [removed] = store.splice(idx, 1);
        return structuredClone(removed);
      },
      async deleteOne(filter: Doc) {
        const idx = store.findIndex((d) => matchesFilter(d, filter));
        if (idx === -1) return { deletedCount: 0 };
        store.splice(idx, 1);
        return { deletedCount: 1 };
      },
      async deleteMany(filter: Doc) {
        let deletedCount = 0;
        for (let i = store.length - 1; i >= 0; i--) {
          if (matchesFilter(store[i], filter)) {
            store.splice(i, 1);
            deletedCount++;
          }
        }
        return { deletedCount };
      },
      aggregate(pipeline: Doc[]) {
        return {
          async toArray() {
            let rows = store.map((d) => structuredClone(d));
            for (const stage of pipeline) {
              if (stage.$match) {
                rows = rows.filter((d) => matchesFilter(d, stage.$match));
              } else if (stage.$group) {
                let total = 0;
                for (const row of rows) {
                  const expr = stage.$group.total?.$sum;
                  if (expr?.$cond) {
                    const isCredit = row.direction === "credit";
                    total += isCredit ? Number(row.amount ?? 0) : -Number(row.amount ?? 0);
                  } else if (typeof expr === "string" && expr.startsWith("$")) {
                    total += Number(row[expr.slice(1)] ?? 0);
                  }
                }
                rows = [{ _id: null, total }];
              }
            }
            return rows;
          },
        };
      },
    };
  };

  return {
    stores,
    collection: (name: string) => makeCollection(name),
    async command() {
      return { ok: 1 };
    },
  };
}

let memoryDb: ReturnType<typeof createMemoryDb>;

async function api(path: string, init: RequestInit & { cookie?: string; rawBody?: string } = {}) {
  const rawString = init.rawBody ?? (typeof init.body === "string" ? init.body : "");
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((init.headers as Record<string, string>) ?? {})) {
    headers[k.toLowerCase()] = v;
  }
  if (init.body && !init.rawBody && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  if (rawString && !headers["content-length"]) {
    headers["content-length"] = String(Buffer.byteLength(rawString));
  }
  if (init.cookie) headers.cookie = init.cookie;

  const socket = new Socket();
  Object.defineProperty(socket, "remoteAddress", { value: "127.0.0.1" });
  const req = new IncomingMessage(socket);
  req.method = (init.method ?? "GET").toUpperCase();
  req.url = path;
  req.headers = headers;
  if (rawString) req.push(Buffer.from(rawString, "utf8"));
  req.push(null);

  const res = new ServerResponse(req);
  const chunks: Buffer[] = [];
  let finished = false;
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => {
    resolveDone = () => {
      if (!finished) {
        finished = true;
        resolve();
      }
    };
  });

  res.write = ((chunk: any, enc?: any, cb?: any) => {
    if (chunk) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === "string" ? (enc as BufferEncoding) : "utf8"));
    }
    if (typeof enc === "function") enc();
    else if (typeof cb === "function") cb();
    return true;
  }) as any;

  res.end = ((chunk?: any, enc?: any, cb?: any) => {
    if (chunk && typeof chunk !== "function") {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), typeof enc === "string" ? (enc as BufferEncoding) : "utf8"));
    }
    if (typeof chunk === "function") chunk();
    else if (typeof enc === "function") enc();
    else if (typeof cb === "function") cb();
    resolveDone();
    return res;
  }) as any;

  (app as any)(req, res);
  await done;

  const rawCookies = res.getHeader("set-cookie");
  const cookieList = Array.isArray(rawCookies) ? rawCookies.map(String) : rawCookies ? [String(rawCookies)] : [];
  const cookieHeader = cookieList.map((c) => c.split(";")[0]).join("; ");
  const text = Buffer.concat(chunks).toString("utf8");
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.statusCode, json, text, cookieHeader, headers: res.getHeaders() };
}

before(() => {
  memoryDb = createMemoryDb();
  setDatabaseOverrideForTesting(memoryDb as unknown as Db);
});

beforeEach(() => {
  memoryDb.stores.clear();
});

after(() => {
  setDatabaseOverrideForTesting(null);
});

test("multi-tenant SaaS registration, login, forgot/reset password, and tenant isolation", async () => {
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Alice Founder",
      email: "alice@example.com",
      username: "alice",
      password: "Password1234",
      currency: "USD",
      currencySymbol: "$",
    }),
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.json.profile.plan, "starter");
  assert.ok(reg.cookieHeader.includes("fi_access="));

  // Duplicate user rejected
  const dup = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Alice Clone",
      email: "alice@example.com",
      username: "alice2",
      password: "Password1234",
    }),
  });
  assert.equal(dup.status, 409);

  // Register second tenant Bob
  const bobReg = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Bob Builder",
      email: "bob@example.com",
      username: "bob",
      password: "Password1234",
    }),
  });
  assert.equal(bobReg.status, 201);

  // Alice creates a transaction
  const aliceTx = await api("/api/transactions", {
    method: "POST",
    cookie: reg.cookieHeader,
    body: JSON.stringify({
      type: "expense",
      amount: 120,
      description: "Cloud Hosting",
      date: "2026-03-01",
      category: "Software",
    }),
  });
  assert.equal(aliceTx.status, 201);

  // Bob cannot see or read Alice's transaction (404 isolation)
  const bobRead = await api(`/api/transactions/${aliceTx.json.id}`, { cookie: bobReg.cookieHeader });
  assert.equal(bobRead.status, 404);

  // Forgot & Reset Password flow
  const forgot = await api("/api/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email: "alice@example.com" }),
  });
  assert.equal(forgot.status, 202);

  // Simulate user clicking tokenized reset link stored hashed in DB
  const resetRawToken = "ValidResetTokenForTesting1234567890ABCD";
  const resets = memoryDb.stores.get(collections.passwordResets) ?? [];
  assert.equal(resets.length, 1);
  resets[0].tokenHash = createHash("sha256").update(resetRawToken).digest("hex");

  const reset = await api("/api/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token: resetRawToken, newPassword: "NewPassword9999" }),
  });
  assert.equal(reset.status, 200);

  // Old password fails, new password succeeds (also testing email login)
  const badLogin = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "alice", password: "Password1234" }),
  });
  assert.equal(badLogin.status, 401);

  const goodLogin = await api("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username: "alice@example.com", password: "NewPassword9999" }),
  });
  assert.equal(goodLogin.status, 200);
});

test("budget threshold & low balance notifications fire on expenses and webhook sync", async () => {
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Nia Alerts",
      email: "nia@example.com",
      username: "nia",
      password: "Password1234",
      currency: "INR",
    }),
  });
  const cookie = reg.cookieHeader;

  const accounts = await api("/api/accounts", { cookie });
  assert.equal(accounts.status, 200);
  const primaryId = accounts.json[0].id;

  // Create Food budget for ₹1000
  const budget = await api("/api/budgets", {
    method: "POST",
    cookie,
    body: JSON.stringify({ name: "Food", category: "Food", amount: 1000, period: "monthly" }),
  });
  assert.equal(budget.status, 201);

  // Spend ₹900 -> crosses 85% threshold + drops balance below ₹500 threshold
  const tx = await api("/api/transactions", {
    method: "POST",
    cookie,
    body: JSON.stringify({
      type: "expense",
      amount: 900,
      description: "Dinner",
      date: new Date().toISOString().slice(0, 10),
      category: "Food",
      accountId: primaryId,
    }),
  });
  assert.equal(tx.status, 201);

  // Issue live bank sync token & trigger webhook alert
  const tokenRes = await api("/api/bank-sync/tokens", {
    method: "POST",
    cookie,
    body: JSON.stringify({ accountId: primaryId, label: "Union Bank SMS" }),
  });
  assert.equal(tokenRes.status, 201);

  const hook = await api("/api/bank-sync/webhook", {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenRes.json.token}` },
    body: JSON.stringify({
      text: "Debited INR 250.00 on 2026-03-04 at Cafe Coffee Ref UPI778899",
      category: "Food",
    }),
  });
  assert.equal(hook.status, 201);
  assert.equal(hook.json.status, "imported");

  // Duplicate webhook replay should skip idempotently
  const replay = await api("/api/bank-sync/webhook", {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenRes.json.token}` },
    body: JSON.stringify({
      text: "Debited INR 250.00 on 2026-03-04 at Cafe Coffee Ref UPI778899",
    }),
  });
  assert.equal(replay.json.status, "duplicate");

  const feed = await api("/api/notifications", { cookie });
  assert.equal(feed.status, 200);
  const titles = feed.json.items.map((n: any) => n.title);
  assert.ok(titles.some((t: string) => t.includes("Food budget")));
  assert.ok(titles.some((t: string) => t.includes("Low balance")));
  assert.ok(titles.some((t: string) => t.includes("Live bank alert recorded")));
});

test("receipt upload, OCR extraction, file retrieval, and cleanup", async () => {
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Sam Receipts",
      email: "sam@example.com",
      username: "sam",
      password: "Password1234",
    }),
  });
  const cookie = reg.cookieHeader;

  const receiptText = "ACME COFFEE ROASTERS\nDate: 2026-03-01\nGrand Total: INR 480.50\nThank you";
  const upload = await api("/api/receipts/upload", {
    method: "POST",
    cookie,
    body: JSON.stringify({
      filename: "acme-coffee.txt",
      mimeType: "text/plain",
      contentBase64: Buffer.from(receiptText, "utf8").toString("base64"),
    }),
  });
  assert.equal(upload.status, 201);
  assert.equal(upload.json.ocrStatus, "processed");
  assert.equal(upload.json.amount, 480.5);
  assert.equal(upload.json.purchasedAt, "2026-03-01");
  assert.ok(upload.json.storageKey);

  const download = await api(`/api/receipts/${upload.json.id}/file`, { cookie });
  assert.equal(download.status, 200);
  assert.equal(download.text, receiptText);

  const del = await api(`/api/receipts/${upload.json.id}`, { method: "DELETE", cookie });
  assert.equal(del.status, 204);

  const missing = await api(`/api/receipts/${upload.json.id}/file`, { cookie });
  assert.equal(missing.status, 404);
});

test("Stripe & Razorpay HMAC webhook verification updates workspace plan", async () => {
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({
      name: "Priya Pro",
      email: "priya@example.com",
      username: "priya",
      password: "Password1234",
    }),
  });
  const cookie = reg.cookieHeader;
  const userId = reg.json.profile.id;

  // Reject bad Stripe signature
  const badStripe = await api("/api/billing/webhooks/stripe", {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": "t=123,v1=deadbeef" },
    rawBody: JSON.stringify({ type: "checkout.session.completed" }),
  });
  assert.equal(badStripe.status, 400);

  // Valid Stripe signature upgrades user to Pro
  const stripePayload = JSON.stringify({
    type: "checkout.session.completed",
    data: {
      object: {
        customer: "cus_test_123",
        subscription: "sub_test_123",
        metadata: { profileId: String(userId), plan: "pro", interval: "monthly" },
      },
    },
  });
  const ts = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!).update(`${ts}.${stripePayload}`).digest("hex");

  const goodStripe = await api("/api/billing/webhooks/stripe", {
    method: "POST",
    headers: { "Content-Type": "application/json", "stripe-signature": `t=${ts},v1=${v1}` },
    rawBody: stripePayload,
  });
  assert.equal(goodStripe.status, 200);

  const billingStatus = await api("/api/billing/status", { cookie });
  assert.equal(billingStatus.status, 200);
  assert.equal(billingStatus.json.currentPlan, "pro");

  // Valid Razorpay webhook upgrades user to Wealth
  const rzpPayload = JSON.stringify({
    event: "payment_link.paid",
    payload: {
      payment_link: {
        entity: {
          id: "plink_test_999",
          notes: { profileId: String(userId), plan: "wealth", interval: "annual" },
        },
      },
    },
  });
  const rzpSig = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET!).update(rzpPayload).digest("hex");
  const goodRzp = await api("/api/billing/webhooks/razorpay", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-razorpay-signature": rzpSig },
    rawBody: rzpPayload,
  });
  assert.equal(goodRzp.status, 200);

  const updatedStatus = await api("/api/billing/status", { cookie });
  assert.equal(updatedStatus.json.currentPlan, "wealth");
});
