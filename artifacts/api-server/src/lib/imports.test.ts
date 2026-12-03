import assert from "node:assert/strict";
import test from "node:test";
import {
  computeTransactionFingerprint,
  parseAmountValue,
  parseBankAlertText,
  parseStatementCsv,
  parseStatementDate,
} from "./imports.ts";

test("parseStatementDate supports ISO, DMY, 2-digit years, and month names", () => {
  assert.equal(parseStatementDate("2026-12-02"), "2026-12-02");
  assert.equal(parseStatementDate("2026-12-02 18:45:10"), "2026-12-02");
  assert.equal(parseStatementDate("02/12/2026"), "2026-12-02");
  assert.equal(parseStatementDate("02-12-26"), "2026-12-02");
  assert.equal(parseStatementDate("02-Dec-2026"), "2026-12-02");
  assert.equal(parseStatementDate("31/02/2026"), null);
});

test("parseAmountValue strips INR markers and extracts Cr/Dr sign", () => {
  assert.deepEqual(parseAmountValue("₹1,250.50"), { amount: 1250.5, sign: null });
  assert.deepEqual(parseAmountValue("Rs. 4,500.00 Dr"), { amount: 4500, sign: "expense" });
  assert.deepEqual(parseAmountValue("INR 12,000 Cr"), { amount: 12000, sign: "income" });
  assert.deepEqual(parseAmountValue("(350.25)"), { amount: 350.25, sign: "expense" });
});

test("parseStatementCsv handles Union Bank style metadata headers and Debit/Credit columns", () => {
  const csv = [
    "Union Bank of India Statement",
    "Account Number,XXXX1234",
    "",
    "Tran Date,Particulars,Chq/Ref No,Debit,Credit,Balance",
    "01-Dec-2026,Opening Balance,,,,50000.00",
    "02-Dec-2026,UPI/SWIGGY/123456,UTR99881,420.00,,49580.00",
    "02-Dec-2026,NEFT SALARY,UTR99882,,85000.00,134580.00",
    "02-Dec-2026,Closing Balance,,,,134580.00",
  ].join("\n");

  const parsed = parseStatementCsv(csv);
  assert.equal(parsed.headerRowIndex, 2);
  assert.equal(parsed.ignored, 2);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], {
    row: 4,
    date: "2026-12-02",
    amount: 420,
    type: "expense",
    description: "UPI/SWIGGY/123456",
    category: null,
    reference: "UTR99881",
    occurrence: 0,
    valid: true,
    reason: null,
  });
  assert.equal(parsed.rows[1].type, "income");
  assert.equal(parsed.rows[1].amount, 85000);
});

test("same-day identical rows without references get distinct occurrences and fingerprints", () => {
  const csv = [
    "Date,Amount,Description,Type",
    "2026-12-02,150,Third Wave Coffee,expense",
    "2026-12-02,150,Third Wave Coffee,expense",
  ].join("\n");

  const parsed = parseStatementCsv(csv);
  assert.equal(parsed.rows[0].occurrence, 0);
  assert.equal(parsed.rows[1].occurrence, 1);

  const fp0 = computeTransactionFingerprint(1, parsed.rows[0].date, parsed.rows[0].amount, parsed.rows[0].description, "expense", null, parsed.rows[0].occurrence);
  const fp1 = computeTransactionFingerprint(1, parsed.rows[1].date, parsed.rows[1].amount, parsed.rows[1].description, "expense", null, parsed.rows[1].occurrence);
  assert.notEqual(fp0, fp1);
});

test("rows with distinct references on the same day produce distinct fingerprints", () => {
  const fpA = computeTransactionFingerprint(1, "2026-12-02", 150, "Cafe", "expense", "UTR1", 0);
  const fpB = computeTransactionFingerprint(1, "2026-12-02", 150, "Cafe", "expense", "UTR2", 0);
  assert.notEqual(fpA, fpB);
});

test("parseBankAlertText parses Union Bank debit and credit SMS alerts", () => {
  const debit = parseBankAlertText(
    "A/c *4321 debited for Rs 540.00 on 02-12-26; UPI/ZOMATO Ref 633701234567. Avl Bal Rs 12000.00 -Union Bank of India",
  );
  assert.deepEqual(debit, {
    date: "2026-12-02",
    amount: 540,
    type: "expense",
    description: "UPI/ZOMATO",
    reference: "633701234567",
  });

  const credit = parseBankAlertText(
    "Your Union Bank A/c XX4321 is credited by INR 25,000.00 on 01-Dec-2026 via NEFT Ref UTR99887766.",
  );
  assert.equal(credit?.type, "income");
  assert.equal(credit?.amount, 25000);
  assert.equal(credit?.date, "2026-12-01");
  assert.equal(credit?.reference, "UTR99887766");
});
