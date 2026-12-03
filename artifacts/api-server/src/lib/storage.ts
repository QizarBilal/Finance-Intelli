import { createHash, createHmac, randomUUID } from "node:crypto";
import { collections, getCollection } from "@workspace/db";

const S3_CONFIG_KEYS = ["S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"] as const;

export function isS3Configured(): boolean {
  return S3_CONFIG_KEYS.every((k) => Boolean(process.env[k]?.trim()));
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function encodeS3Key(key: string): string {
  return key
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildS3Request(method: "PUT" | "GET" | "DELETE", key: string, payload: Buffer, contentType?: string) {
  const endpoint = process.env.S3_ENDPOINT!.replace(/\/$/, "");
  const bucket = process.env.S3_BUCKET!;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID!;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY!;
  const region = process.env.S3_REGION?.trim() || "auto";

  const baseUrl = new URL(`${endpoint}/${bucket}/${encodeS3Key(key)}`);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(payload);

  const headerEntries: Array<[string, string]> = [
    ["host", baseUrl.host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzDate],
  ];
  if (contentType) {
    headerEntries.push(["content-type", contentType]);
  }
  headerEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headerEntries.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = headerEntries.map(([k]) => k).join(";");
  const canonicalRequest = [
    method,
    baseUrl.pathname,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  const headers: Record<string, string> = {
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  if (contentType) headers["content-type"] = contentType;

  return { url: baseUrl.toString(), headers };
}

export async function uploadReceiptObject(
  profileId: number,
  filename: string,
  contentType: string,
  buffer: Buffer,
): Promise<{ storageKey: string; backend: "s3" | "mongodb" }> {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "receipt";
  const storageKey = `receipts/${profileId}/${randomUUID()}-${safeName}`;

  if (isS3Configured()) {
    const req = buildS3Request("PUT", storageKey, buffer, contentType);
    const response = await fetch(req.url, {
      method: "PUT",
      headers: req.headers,
      body: new Uint8Array(buffer),
    });
    if (!response.ok) {
      throw new Error(`Object storage upload failed (${response.status})`);
    }
    return { storageKey, backend: "s3" };
  }

  const blobs = await getCollection(collections.receiptBlobs);
  await blobs.insertOne({
    profileId,
    storageKey,
    contentType,
    size: buffer.length,
    dataBase64: buffer.toString("base64"),
    createdAt: new Date(),
  });
  return { storageKey, backend: "mongodb" };
}

export async function getReceiptObject(
  profileId: number,
  storageKey: string,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  const blobs = await getCollection(collections.receiptBlobs);
  const local: any = await blobs.findOne({ profileId, storageKey });
  if (local?.dataBase64) {
    return {
      buffer: Buffer.from(local.dataBase64, "base64"),
      contentType: local.contentType || "application/octet-stream",
    };
  }

  if (isS3Configured()) {
    const req = buildS3Request("GET", storageKey, Buffer.alloc(0));
    const response = await fetch(req.url, { method: "GET", headers: req.headers });
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      contentType: response.headers.get("content-type") || "application/octet-stream",
    };
  }

  return null;
}

export async function deleteReceiptObject(profileId: number, storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  const blobs = await getCollection(collections.receiptBlobs);
  await blobs.deleteOne({ profileId, storageKey });

  if (isS3Configured()) {
    try {
      const req = buildS3Request("DELETE", storageKey, Buffer.alloc(0));
      await fetch(req.url, { method: "DELETE", headers: req.headers });
    } catch {
      /* best effort remote cleanup after Mongo metadata deletion */
    }
  }
}

export async function extractReceiptMetadata(input: {
  filename: string;
  mimeType: string;
  buffer: Buffer;
  rawText?: string;
}): Promise<{
  merchant: string | null;
  amount: number | null;
  purchasedAt: string | null;
  ocrStatus: "processed" | "manual_review";
  extractedData: Record<string, unknown>;
}> {
  const cleanText = input.rawText?.trim() || (input.mimeType.startsWith("text/") ? input.buffer.toString("utf8") : "");

  // Optional Gemini Vision OCR when GEMINI_API_KEY is configured and input is image/pdf
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiKey && (input.mimeType.startsWith("image/") || input.mimeType === "application/pdf")) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  {
                    text: 'Extract JSON with keys merchant (string|null), amount (number|null), purchasedAt (YYYY-MM-DD|null), taxAmount (number|null), currency (string|null). Return only JSON.',
                  },
                  {
                    inlineData: {
                      mimeType: input.mimeType,
                      data: input.buffer.toString("base64"),
                    },
                  },
                ],
              },
            ],
            generationConfig: { responseMimeType: "application/json" },
          }),
        },
      );
      if (res.ok) {
        const json: any = await res.json();
        const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (raw) {
          const parsed = JSON.parse(raw);
          return {
            merchant: typeof parsed.merchant === "string" ? parsed.merchant.trim() : null,
            amount: typeof parsed.amount === "number" && Number.isFinite(parsed.amount) ? parsed.amount : null,
            purchasedAt: typeof parsed.purchasedAt === "string" ? parsed.purchasedAt : null,
            ocrStatus: "processed",
            extractedData: { engine: "gemini-vision", ...parsed },
          };
        }
      }
    } catch {
      /* fall back cleanly to deterministic filename/text parser */
    }
  }

  // Deterministic text + filename extraction
  const source = `${cleanText}\n${input.filename}`;
  const amountMatch =
    source.match(/(?:grand\s*total|total\s*amount|amount\s*paid|net\s*total|total)[^\d₹$€£]{0,12}(?:INR|USD|EUR|GBP|Rs\.?|₹|\$|€|£)?\s*([\d,]+\.\d{1,2}|\d{2,})/i) ??
    source.match(/(?:₹|Rs\.?|INR|\$|€|£)\s*([\d,]+\.\d{1,2}|\d{2,})/i);
  const parsedAmount = amountMatch ? Number(amountMatch[1].replace(/,/g, "")) : null;

  const isoDate = source.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] ?? null;
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 3 && !/^(receipt|tax invoice|invoice|bill|date|total|amount)/i.test(l));

  const fallbackMerchant = input.filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b20\d{2}\b|\b\d{4,}\b/g, "")
    .trim();

  const merchant = lines[0]?.slice(0, 60) || (fallbackMerchant.length >= 2 ? fallbackMerchant : null);

  const hasExtracted = Boolean(merchant || parsedAmount || isoDate);
  return {
    merchant,
    amount: parsedAmount && Number.isFinite(parsedAmount) ? parsedAmount : null,
    purchasedAt: isoDate,
    ocrStatus: hasExtracted && (parsedAmount !== null || cleanText.length > 0) ? "processed" : "manual_review",
    extractedData: {
      engine: cleanText ? "text-heuristic" : "filename-heuristic",
      mimeType: input.mimeType,
      bytes: input.buffer.length,
    },
  };
}
