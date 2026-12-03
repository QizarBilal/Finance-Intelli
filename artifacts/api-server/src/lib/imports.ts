import { createHash } from "node:crypto";

export interface ParsedStatementRow {
  row: number;
  date: string;
  amount: number;
  type: "income" | "expense" | null;
  description: string;
  category: string | null;
  reference: string | null;
  occurrence: number;
  valid: boolean;
  reason: string | null;
}

export interface ColumnMapping {
  date?: string;
  description?: string;
  amount?: string;
  debit?: string;
  credit?: string;
  type?: string;
  category?: string;
  reference?: string;
  status?: string;
}

export interface ParseStatementResult {
  headers: string[];
  headerRowIndex: number;
  rows: ParsedStatementRow[];
  ignored: number;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

const SUMMARY_DESCRIPTIONS = new Set([
  "opening balance",
  "closing balance",
  "brought forward",
  "carried forward",
  "b/f",
  "c/f",
  "total",
  "grand total",
]);

const HEADER_ALIASES = {
  date: ["date", "transactiondate", "txndate", "trandate", "valuedate", "postingdate", "txdate", "txndatetime", "dateandtime"],
  description: [
    "transactiondetails", "description", "particulars", "narration", "remarks",
    "details", "merchant", "transactiondescription", "transactionparticulars", "chqremarks",
  ],
  amount: ["amount", "transactionamount", "txnamount", "paidamount", "amountinr", "inr"],
  debit: ["debit", "debitamount", "debitamt", "withdrawal", "withdrawalamt", "withdrawalamount", "dr", "dramount", "paidout"],
  credit: ["credit", "creditamount", "creditamt", "deposit", "depositamt", "depositamount", "cr", "cramount", "paidin"],
  type: ["type", "transactiontype", "txntype", "transactiondirection", "drcr", "crdr", "indicator"],
  category: ["category", "subcategory"],
  reference: ["transactionid", "txnid", "referenceno", "referenceid", "refno", "chqrefno", "utr", "utrno", "upiid", "tranid", "ref"],
  status: ["status", "transactionstatus", "txnstatus"],
};

export function normalizeHeaderName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function detectDelimiter(input: string): "," | "\t" | ";" {
  const sampleLines = input.split(/\r?\n/).filter((line) => line.trim().length > 0).slice(0, 25);
  const scores: Record<"," | "\t" | ";", number> = { ",": 0, "\t": 0, ";": 0 };
  for (const line of sampleLines) {
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && quoted && line[i + 1] === '"') {
        i++;
      } else if (ch === '"') {
        quoted = !quoted;
      } else if (!quoted && (ch === "," || ch === "\t" || ch === ";")) {
        scores[ch]++;
      }
    }
  }
  if (scores["\t"] > scores[","] && scores["\t"] >= scores[";"]) return "\t";
  if (scores[";"] > scores[","] && scores[";"] > scores["\t"]) return ";";
  return ",";
}

export function parseDelimitedGrid(input: string): string[][] {
  const clean = input.replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(clean);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"' && quoted && clean[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      row.push(cell.trim());
      cell = "";
    } else if ((ch === "\n" || ch === "\r") && !quoted) {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

function validateCalendarDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseStatementDate(value: string): string | null {
  const raw = value.trim().replace(/\s+/g, " ");
  if (!raw) return null;

  const iso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T\s])/);
  if (iso) {
    return validateCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }

  const dmy4 = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:$|[T\s])/);
  if (dmy4) {
    return validateCalendarDate(Number(dmy4[3]), Number(dmy4[2]), Number(dmy4[1]));
  }

  const dmy2 = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?:$|[T\s])/);
  if (dmy2) {
    const yy = Number(dmy2[3]);
    const year = yy < 70 ? 2000 + yy : 1900 + yy;
    return validateCalendarDate(year, Number(dmy2[2]), Number(dmy2[1]));
  }

  const dMonY = raw.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/,]+(\d{2,4})(?:$|\s)/);
  if (dMonY) {
    const month = MONTH_MAP[dMonY[2].toLowerCase()];
    if (!month) return null;
    const rawYear = Number(dMonY[3]);
    const year = dMonY[3].length === 2 ? (rawYear < 70 ? 2000 + rawYear : 1900 + rawYear) : rawYear;
    return validateCalendarDate(year, month, Number(dMonY[1]));
  }

  const monDY = raw.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:$|\s)/);
  if (monDY) {
    const month = MONTH_MAP[monDY[1].toLowerCase()];
    if (!month) return null;
    return validateCalendarDate(Number(monDY[3]), month, Number(monDY[2]));
  }

  return null;
}

export function parseAmountValue(raw: string): { amount: number; sign: "income" | "expense" | null } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "-" || trimmed === "--") {
    return { amount: 0, sign: null };
  }

  let sign: "income" | "expense" | null = null;
  if (/^\(.*\)$/.test(trimmed) || /\bdr\b/i.test(trimmed) || trimmed.startsWith("-")) {
    sign = "expense";
  } else if (/\bcr\b/i.test(trimmed) || trimmed.startsWith("+")) {
    sign = "income";
  }

  const numericText = trimmed
    .replace(/\b(?:rs\.?|inr|usd|eur|gbp)\s*/gi, "")
    .replace(/\s*(?:cr|dr)\b/gi, "")
    .replace(/[₹$,\s()]/g, "")
    .replace(/^[+-]/, "");

  if (!numericText || !/^\d+(?:\.\d+)?$/.test(numericText)) {
    return { amount: Number.NaN, sign };
  }
  const amount = Number(numericText);
  return { amount: Number.isFinite(amount) ? amount : Number.NaN, sign };
}

function resolveColumnIndices(headerRow: string[], mapping?: ColumnMapping) {
  const normalized = headerRow.map(normalizeHeaderName);
  const findMapped = (explicit?: string, aliases?: string[]) => {
    if (explicit) {
      const target = normalizeHeaderName(explicit);
      const exactIdx = normalized.indexOf(target);
      if (exactIdx >= 0) return exactIdx;
    }
    if (!aliases) return -1;
    return normalized.findIndex((col) => aliases.includes(col));
  };

  return {
    date: findMapped(mapping?.date, HEADER_ALIASES.date),
    description: findMapped(mapping?.description, HEADER_ALIASES.description),
    amount: findMapped(mapping?.amount, HEADER_ALIASES.amount),
    debit: findMapped(mapping?.debit, HEADER_ALIASES.debit),
    credit: findMapped(mapping?.credit, HEADER_ALIASES.credit),
    type: findMapped(mapping?.type, HEADER_ALIASES.type),
    category: findMapped(mapping?.category, HEADER_ALIASES.category),
    reference: findMapped(mapping?.reference, HEADER_ALIASES.reference),
    status: findMapped(mapping?.status, HEADER_ALIASES.status),
  };
}

export function detectHeaderRow(grid: string[][], mapping?: ColumnMapping) {
  const scanLimit = Math.min(grid.length, 30);
  let best: { headerRowIndex: number; headers: string[]; cols: ReturnType<typeof resolveColumnIndices>; score: number } | null = null;

  for (let i = 0; i < scanLimit; i++) {
    const candidate = grid[i];
    if (candidate.filter(Boolean).length < 2) continue;
    const cols = resolveColumnIndices(candidate, mapping);
    const hasAmountSource = cols.amount >= 0 || cols.debit >= 0 || cols.credit >= 0;
    if (cols.date >= 0 && cols.description >= 0 && hasAmountSource) {
      const score = [cols.date, cols.description, cols.amount, cols.debit, cols.credit, cols.type, cols.reference, cols.category]
        .filter((idx) => idx >= 0).length;
      if (!best || score > best.score) {
        best = { headerRowIndex: i, headers: candidate, cols, score };
      }
    }
  }
  return best;
}

export function parseStatementCsv(
  input: string,
  mapping?: ColumnMapping,
  maxRows = 10000,
): ParseStatementResult {
  const grid = parseDelimitedGrid(input);
  if (grid.length < 2) {
    throw new Error("This file has no transaction rows.");
  }

  const detected = detectHeaderRow(grid, mapping);
  if (!detected) {
    throw new Error(
      "Could not identify Date, Description/Particulars, and Amount (or Debit/Credit) columns. Check the CSV header row or select columns manually.",
    );
  }

  const { headerRowIndex, headers, cols } = detected;
  const occurrences = new Map<string, number>();
  const rows: ParsedStatementRow[] = [];
  let ignored = 0;

  for (const line of grid.slice(headerRowIndex + 1, headerRowIndex + 1 + maxRows)) {
    const rawDate = cols.date >= 0 ? (line[cols.date] ?? "") : "";
    const rawDesc = cols.description >= 0 ? (line[cols.description] ?? "").trim() : "";
    const rawStatus = cols.status >= 0 ? (line[cols.status] ?? "").toLowerCase() : "";

    if (rawStatus && /fail|declin|cancel|revers|pending|unsuccess/.test(rawStatus)) {
      ignored++;
      continue;
    }
    if (SUMMARY_DESCRIPTIONS.has(rawDesc.toLowerCase())) {
      ignored++;
      continue;
    }
    // Skip repeated header rows or completely blank lines
    if (normalizeHeaderName(rawDate) === "date" && normalizeHeaderName(rawDesc) === "description") {
      ignored++;
      continue;
    }

    const date = parseStatementDate(rawDate);
    let amount = Number.NaN;
    let type: "income" | "expense" | null = null;
    let invalidReason: string | null = null;

    if (cols.debit >= 0 || cols.credit >= 0) {
      const debitVal = cols.debit >= 0 ? parseAmountValue(line[cols.debit] ?? "") : { amount: 0, sign: null };
      const creditVal = cols.credit >= 0 ? parseAmountValue(line[cols.credit] ?? "") : { amount: 0, sign: null };
      const hasDebit = Number.isFinite(debitVal.amount) && debitVal.amount > 0;
      const hasCredit = Number.isFinite(creditVal.amount) && creditVal.amount > 0;

      if (hasDebit && hasCredit) {
        invalidReason = "Both Debit and Credit have values";
      } else if (hasDebit) {
        amount = debitVal.amount;
        type = "expense";
      } else if (hasCredit) {
        amount = creditVal.amount;
        type = "income";
      } else if (cols.amount >= 0) {
        const single = parseAmountValue(line[cols.amount] ?? "");
        amount = single.amount;
        type = single.sign;
      }
    } else if (cols.amount >= 0) {
      const single = parseAmountValue(line[cols.amount] ?? "");
      amount = single.amount;
      type = single.sign;
    }

    if (!type && cols.type >= 0) {
      const dir = (line[cols.type] ?? "").trim().toLowerCase();
      if (/income|credit|received|refund|cashback|deposit|\bcr\b/.test(dir)) type = "income";
      else if (/expense|debit|paid|sent|withdraw|\bdr\b/.test(dir)) type = "expense";
    } else if (cols.type >= 0) {
      const dir = (line[cols.type] ?? "").trim().toLowerCase();
      if (/income|credit|received|refund|cashback|deposit|\bcr\b/.test(dir)) type = "income";
      else if (/expense|debit|paid|sent|withdraw|\bdr\b/.test(dir)) type = "expense";
    }

    if (!date) invalidReason = invalidReason ?? "Invalid date";
    else if (!Number.isFinite(amount) || amount <= 0) invalidReason = invalidReason ?? "Invalid amount";
    else if (!type) invalidReason = invalidReason ?? "Unknown transaction type";
    else if (!rawDesc) invalidReason = invalidReason ?? "Description is required";

    const reference = cols.reference >= 0 ? (line[cols.reference] ?? "").trim() || null : null;
    const category = cols.category >= 0 ? (line[cols.category] ?? "").trim() || null : null;

    let occurrence = 0;
    if (date && Number.isFinite(amount) && amount > 0 && type && rawDesc && !reference) {
      const occKey = `${date}|${amount.toFixed(2)}|${rawDesc.toLowerCase().replace(/\s+/g, " ")}|${type}`;
      occurrence = occurrences.get(occKey) ?? 0;
      occurrences.set(occKey, occurrence + 1);
    }

    const valid = !invalidReason;
    if (!valid && !rawDate && !rawDesc) {
      ignored++;
      continue;
    }
    rows.push({
      row: headerRowIndex + rows.length + 2,
      date: date ?? rawDate,
      amount: Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0,
      type,
      description: rawDesc,
      category,
      reference,
      occurrence,
      valid,
      reason: invalidReason,
    });
  }

  return { headers, headerRowIndex, rows, ignored };
}

export function computeTransactionFingerprint(
  accountId: number,
  date: string,
  amount: number,
  description: string,
  type: string,
  reference?: string | null,
  occurrence?: number | null,
): string {
  const parts = [
    String(accountId),
    date,
    amount.toFixed(2),
    description.toLowerCase().replace(/\s+/g, " ").trim(),
    type,
  ];
  const ref = typeof reference === "string" ? reference.trim() : "";
  if (ref) {
    parts.push(`ref:${ref.toLowerCase()}`);
  } else if (typeof occurrence === "number" && occurrence > 0) {
    parts.push(`occ:${occurrence}`);
  }
  return createHash("sha256").update(parts.join("|")).digest("hex");
}

export interface ParsedBankAlert {
  date: string;
  amount: number;
  type: "income" | "expense";
  description: string;
  reference: string | null;
}

/**
 * Parses common Indian bank (including Union Bank of India) SMS / email transaction alerts.
 */
export function parseBankAlertText(rawText: string, fallbackDate = new Date().toISOString().slice(0, 10)): ParsedBankAlert | null {
  const text = rawText.replace(/\s+/g, " ").trim();
  if (!text) return null;

  const isDebit = /\b(?:debited|withdrawn|spent|paid|sent|dr\.?|purchase)\b/i.test(text);
  const isCredit = /\b(?:credited|received|deposited|refund|cashback|cr\.?)\b/i.test(text);
  if (isDebit === isCredit) return null;
  const type: "income" | "expense" = isCredit ? "income" : "expense";

  const amountMatch =
    text.match(/(?:rs\.?|inr|₹)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/i) ??
    text.match(/(?:amount|amt|for|of|by)\s+(?:rs\.?|inr|₹)?\s*([0-9][0-9,]*(?:\.\d{1,2})?)/i);
  if (!amountMatch) return null;
  const amount = Number(amountMatch[1].replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const dateMatch = text.match(/\b(\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|\d{1,2}[-\s][A-Za-z]{3,9}[-\s]\d{2,4})\b/);
  const parsedDate = dateMatch ? parseStatementDate(dateMatch[1]) : null;
  const date = parsedDate ?? fallbackDate;

  const refMatch = text.match(/(?:ref(?:erence)?(?:\s*no\.?)?|utr|upi(?:\s*ref)?|txn(?:\s*id)?|chq(?:\s*no)?)\s*[:#-]?\s*([A-Za-z0-9]{6,32})/i);
  const reference = refMatch ? refMatch[1] : null;

  const upiMatch = text.match(/\b((?:UPI|IMPS|NEFT|RTGS)\/[A-Za-z0-9@._/\- ]{2,60}?)(?=\s*(?:\b(?:on|ref|utr|avbl|avl|bal|balance|not|if)\b|[.;]|$))/i);
  const merchantMatch =
    upiMatch ??
    text.match(/\b(?:to|at|from|info|towards|by|via)\s+([A-Za-z0-9@._/\- ]{2,60}?)(?=\s*(?:\b(?:on|ref|utr|avbl|avl|bal|balance|not|if)\b|[.;]|$))/i);
  const description = (merchantMatch?.[1] ?? text).trim().slice(0, 200);

  return { date, amount, type, description, reference };
}
