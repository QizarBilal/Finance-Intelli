export type ParsedImportRow = {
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
};

export type ColumnMapping = {
  date?: string;
  description?: string;
  amount?: string;
  debit?: string;
  credit?: string;
  type?: string;
  category?: string;
  reference?: string;
  status?: string;
};

export type StatementParseOutcome = {
  headers: string[];
  headerRowIndex: number;
  rows: ParsedImportRow[];
  ignored: number;
};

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

const normalizeHeader = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

function detectDelimiter(input: string): "," | "\t" | ";" {
  const sample = input.split(/\r?\n/).filter((l) => l.trim().length > 0).slice(0, 25);
  const scores: Record<"," | "\t" | ";", number> = { ",": 0, "\t": 0, ";": 0 };
  for (const line of sample) {
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && quoted && line[i + 1] === '"') i++;
      else if (ch === '"') quoted = !quoted;
      else if (!quoted && (ch === "," || ch === "\t" || ch === ";")) scores[ch]++;
    }
  }
  if (scores["\t"] > scores[","] && scores["\t"] >= scores[";"]) return "\t";
  if (scores[";"] > scores[","] && scores[";"] > scores["\t"]) return ";";
  return ",";
}

export function parseCsvGrid(input: string): string[][] {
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

function validateDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function parseDateCell(value: string): string | null {
  const raw = value.trim().replace(/\s+/g, " ");
  if (!raw) return null;
  const iso = raw.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T\s])/);
  if (iso) return validateDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dmy4 = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?:$|[T\s])/);
  if (dmy4) return validateDate(Number(dmy4[3]), Number(dmy4[2]), Number(dmy4[1]));
  const dmy2 = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?:$|[T\s])/);
  if (dmy2) {
    const yy = Number(dmy2[3]);
    return validateDate(yy < 70 ? 2000 + yy : 1900 + yy, Number(dmy2[2]), Number(dmy2[1]));
  }
  const dMonY = raw.match(/^(\d{1,2})[-\s/]([A-Za-z]{3,9})[-\s/,]+(\d{2,4})(?:$|\s)/);
  if (dMonY) {
    const month = MONTH_MAP[dMonY[2].toLowerCase()];
    if (!month) return null;
    const rawYear = Number(dMonY[3]);
    const year = dMonY[3].length === 2 ? (rawYear < 70 ? 2000 + rawYear : 1900 + rawYear) : rawYear;
    return validateDate(year, month, Number(dMonY[1]));
  }
  const monDY = raw.match(/^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:$|\s)/);
  if (monDY) {
    const month = MONTH_MAP[monDY[1].toLowerCase()];
    return month ? validateDate(Number(monDY[3]), month, Number(monDY[2])) : null;
  }
  return null;
}

function parseAmountCell(raw: string): { amount: number; sign: "income" | "expense" | null } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "-" || trimmed === "--") return { amount: 0, sign: null };
  let sign: "income" | "expense" | null = null;
  if (/^\(.*\)$/.test(trimmed) || /\bdr\b/i.test(trimmed) || trimmed.startsWith("-")) sign = "expense";
  else if (/\bcr\b/i.test(trimmed) || trimmed.startsWith("+")) sign = "income";

  const numericText = trimmed
    .replace(/\b(?:rs\.?|inr|usd|eur|gbp)\s*/gi, "")
    .replace(/\s*(?:cr|dr)\b/gi, "")
    .replace(/[₹$,\s()]/g, "")
    .replace(/^[+-]/, "");
  if (!numericText || !/^\d+(?:\.\d+)?$/.test(numericText)) return { amount: Number.NaN, sign };
  const amount = Number(numericText);
  return { amount: Number.isFinite(amount) ? amount : Number.NaN, sign };
}

function resolveColumns(headerRow: string[], mapping?: ColumnMapping) {
  const normalized = headerRow.map(normalizeHeader);
  const findMapped = (explicit?: string, aliases?: string[]) => {
    if (explicit) {
      const idx = normalized.indexOf(normalizeHeader(explicit));
      if (idx >= 0) return idx;
    }
    return aliases ? normalized.findIndex((c) => aliases.includes(c)) : -1;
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

export function extractCandidateHeaders(text: string): string[] {
  const grid = parseCsvGrid(text);
  return grid.find((row) => row.filter(Boolean).length >= 3) ?? grid[0] ?? [];
}

export function parseStatementText(text: string, mapping?: ColumnMapping): StatementParseOutcome {
  const grid = parseCsvGrid(text);
  if (grid.length < 2) throw new Error("This file has no transaction rows.");

  let best: { headerRowIndex: number; headers: string[]; cols: ReturnType<typeof resolveColumns>; score: number } | null = null;
  for (let i = 0; i < Math.min(grid.length, 30); i++) {
    const candidate = grid[i];
    if (candidate.filter(Boolean).length < 2) continue;
    const cols = resolveColumns(candidate, mapping);
    const hasAmount = cols.amount >= 0 || cols.debit >= 0 || cols.credit >= 0;
    if (cols.date >= 0 && cols.description >= 0 && hasAmount) {
      const score = [cols.date, cols.description, cols.amount, cols.debit, cols.credit, cols.type, cols.reference, cols.category]
        .filter((idx) => idx >= 0).length;
      if (!best || score > best.score) best = { headerRowIndex: i, headers: candidate, cols, score };
    }
  }
  if (!best) {
    throw new Error("Could not identify Date, Description/Particulars, and Amount (or Debit/Credit) columns. You can map the columns manually below.");
  }

  const { headerRowIndex, headers, cols } = best;
  const occurrences = new Map<string, number>();
  const rows: ParsedImportRow[] = [];
  let ignored = 0;

  for (const line of grid.slice(headerRowIndex + 1)) {
    const rawDate = cols.date >= 0 ? (line[cols.date] ?? "") : "";
    const rawDesc = cols.description >= 0 ? (line[cols.description] ?? "").trim() : "";
    const status = cols.status >= 0 ? (line[cols.status] ?? "").toLowerCase() : "";

    if (status && /fail|declin|cancel|revers|pending|unsuccess/.test(status)) { ignored++; continue; }
    if (SUMMARY_DESCRIPTIONS.has(rawDesc.toLowerCase())) { ignored++; continue; }
    if (normalizeHeader(rawDate) === "date" && normalizeHeader(rawDesc) === "description") { ignored++; continue; }

    const date = parseDateCell(rawDate);
    let amount = Number.NaN;
    let type: "income" | "expense" | null = null;
    let invalidReason: string | null = null;

    if (cols.debit >= 0 || cols.credit >= 0) {
      const d = cols.debit >= 0 ? parseAmountCell(line[cols.debit] ?? "") : { amount: 0, sign: null };
      const c = cols.credit >= 0 ? parseAmountCell(line[cols.credit] ?? "") : { amount: 0, sign: null };
      const hasDebit = Number.isFinite(d.amount) && d.amount > 0;
      const hasCredit = Number.isFinite(c.amount) && c.amount > 0;
      if (hasDebit && hasCredit) invalidReason = "Both Debit and Credit have values";
      else if (hasDebit) { amount = d.amount; type = "expense"; }
      else if (hasCredit) { amount = c.amount; type = "income"; }
      else if (cols.amount >= 0) {
        const single = parseAmountCell(line[cols.amount] ?? "");
        amount = single.amount;
        type = single.sign;
      }
    } else if (cols.amount >= 0) {
      const single = parseAmountCell(line[cols.amount] ?? "");
      amount = single.amount;
      type = single.sign;
    }

    if (cols.type >= 0) {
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
      const key = `${date}|${amount.toFixed(2)}|${rawDesc.toLowerCase().replace(/\s+/g, " ")}|${type}`;
      occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
    }

    const valid = !invalidReason;
    if (!valid && !rawDate && !rawDesc) { ignored++; continue; }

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

  if (!rows.some((r) => r.valid)) {
    throw new Error("No usable rows found. Check the date format, transaction type, and amount columns.");
  }
  if (rows.length > 5000) {
    throw new Error("This file has more than 5,000 rows. Split it into smaller date ranges and import each separately.");
  }

  return { headers, headerRowIndex, rows, ignored };
}
