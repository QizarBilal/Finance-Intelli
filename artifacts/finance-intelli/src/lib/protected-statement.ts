import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader, type FileEntry } from '@zip.js/zip.js';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { parseDateCell } from './statement-parser';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export class StatementPasswordError extends Error {
  readonly code: 'PASSWORD_REQUIRED' | 'INVALID_PASSWORD';
  constructor(code: 'PASSWORD_REQUIRED' | 'INVALID_PASSWORD', message: string) {
    super(message);
    this.code = code;
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(chunks.join(''));
}

const csvCell = (val: string) => `"${val.replace(/"/g, '""')}"`;

type PdfItem = { str: string; x: number; y: number };

async function extractPdfToCsv(buffer: ArrayBuffer, password?: string): Promise<string> {
  let doc: pdfjsLib.PDFDocumentProxy;
  try {
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer), password: password || undefined });
    doc = await loadingTask.promise;
  } catch (err: any) {
    if (err?.name === 'PasswordException') {
      const code = err.code === 2 ? 'INVALID_PASSWORD' : 'PASSWORD_REQUIRED';
      throw new StatementPasswordError(
        code,
        code === 'INVALID_PASSWORD'
          ? 'The PDF password did not match. For Union Bank PDFs, try first 4 letters of your name (CAPS) + DDMM of DOB, or your Customer ID.'
          : 'This PDF statement is password-protected. Enter the password to unlock it.',
      );
    }
    throw err;
  }

  const allVisualLines: PdfItem[][] = [];
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();
    const rowMap = new Map<number, PdfItem[]>();

    for (const rawItem of content.items as any[]) {
      const str = String(rawItem?.str ?? '').trim();
      if (!str || !Array.isArray(rawItem.transform)) continue;
      const x = Number(rawItem.transform[4] ?? 0);
      const y = Number(rawItem.transform[5] ?? 0);
      const yBucket = Math.round(y / 3) * 3;
      const bucket = rowMap.get(yBucket) ?? [];
      bucket.push({ str, x, y });
      rowMap.set(yBucket, bucket);
    }

    const sortedYs = [...rowMap.keys()].sort((a, b) => b - a);
    for (const yKey of sortedYs) {
      const items = rowMap.get(yKey)!.sort((a, b) => a.x - b.x);
      allVisualLines.push(items);
    }
  }

  // Locate header row to learn column X-anchors so blank Debit/Credit cells never shift left
  const headerIdx = allVisualLines.findIndex((line) => {
    const joined = line.map((i) => i.str.toLowerCase()).join(' ');
    return (
      /\bdate\b/.test(joined) &&
      /(particulars|narration|description|details|remarks)/.test(joined) &&
      /(debit|withdrawal|credit|deposit|amount)/.test(joined)
    );
  });

  if (headerIdx < 0) {
    // Fallback: emit visual lines directly as CSV rows
    return allVisualLines.map((line) => line.map((item) => csvCell(item.str)).join(',')).join('\n');
  }

  const headerItems = allVisualLines[headerIdx];
  const anchors = headerItems.map((item) => ({ label: item.str, x: item.x }));
  const dateColIdx = anchors.findIndex((a) => /date/i.test(a.label));
  const descColIdx = anchors.findIndex((a) => /(particulars|narration|description|details|remarks)/i.test(a.label));

  const gridRows: string[][] = [anchors.map((a) => a.label)];

  for (const line of allVisualLines.slice(headerIdx + 1)) {
    const cells = new Array<string>(anchors.length).fill('');
    for (const item of line) {
      let bestCol = 0;
      let bestDist = Infinity;
      for (let c = 0; c < anchors.length; c++) {
        const dist = Math.abs(item.x - anchors[c].x);
        if (dist < bestDist) {
          bestDist = dist;
          bestCol = c;
        }
      }
      cells[bestCol] = cells[bestCol] ? `${cells[bestCol]} ${item.str}` : item.str;
    }

    const hasDate = dateColIdx >= 0 && parseDateCell(cells[dateColIdx]) !== null;
    const otherNumbers = cells.some((val, idx) => idx !== dateColIdx && idx !== descColIdx && /\d/.test(val));

    // Merge wrapped description continuation lines into the previous transaction row
    if (!hasDate && !otherNumbers && descColIdx >= 0 && cells[descColIdx] && gridRows.length > 1) {
      const prev = gridRows[gridRows.length - 1];
      if (!/^(opening|closing)\s+balance$/i.test(cells[descColIdx]) && !/^page\s+\d+/i.test(cells[descColIdx])) {
        prev[descColIdx] = `${prev[descColIdx]} ${cells[descColIdx]}`.trim();
      }
      continue;
    }

    if (cells.some(Boolean)) {
      gridRows.push(cells);
    }
  }

  return gridRows.map((row) => row.map(csvCell).join(',')).join('\n');
}

async function extractZipEntry(buffer: ArrayBuffer, password?: string): Promise<{ name: string; bytes: Uint8Array }> {
  const reader = new ZipReader(new Uint8ArrayReader(new Uint8Array(buffer)));
  try {
    const entries = await reader.getEntries();
    const target = entries.find(
      (entry): entry is FileEntry => !entry.directory && /\.(csv|tsv|txt|xlsx|xls|pdf)$/i.test(entry.filename),
    );
    if (!target || typeof target.getData !== 'function') {
      throw new Error('No CSV, Excel, or PDF statement was found inside this ZIP file.');
    }
    if (target.encrypted && !password) {
      throw new StatementPasswordError(
        'PASSWORD_REQUIRED',
        'This ZIP archive is password-protected. Enter the password to unlock it.',
      );
    }
    try {
      const bytes = await target.getData(new Uint8ArrayWriter(), password ? { password } : undefined);
      return { name: target.filename, bytes };
    } catch (err: any) {
      if (target.encrypted || /password|decrypt|invalid/i.test(String(err?.message ?? ''))) {
        throw new StatementPasswordError(
          password ? 'INVALID_PASSWORD' : 'PASSWORD_REQUIRED',
          password
            ? 'The ZIP password did not match. Check the password and try again.'
            : 'This ZIP archive is password-protected. Enter the password to unlock it.',
        );
      }
      throw err;
    }
  } finally {
    await reader.close();
  }
}

function htmlTableToCsv(html: string): string | null {
  if (!/<table/i.test(html)) return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rows = [...doc.querySelectorAll('tr')].map((tr) =>
    [...tr.querySelectorAll('th,td')].map((cell) => csvCell((cell.textContent ?? '').replace(/\s+/g, ' ').trim())),
  );
  const nonEmpty = rows.filter((r) => r.some((c) => c !== '""'));
  return nonEmpty.length ? nonEmpty.map((r) => r.join(',')).join('\n') : null;
}

export async function extractStatementText(file: File, password?: string): Promise<string> {
  const name = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();

  if (name.endsWith('.zip')) {
    const inner = await extractZipEntry(buffer, password);
    const slice = inner.bytes.buffer.slice(inner.bytes.byteOffset, inner.bytes.byteOffset + inner.bytes.byteLength) as ArrayBuffer;
    const innerFile = new File([slice], inner.name);
    return extractStatementText(innerFile, password);
  }

  if (name.endsWith('.pdf')) {
    return extractPdfToCsv(buffer, password);
  }

  if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
    // Some Indian banks serve HTML tables with a .xls extension
    const sniff = new TextDecoder().decode(buffer.slice(0, 2048));
    if (/<html|<table/i.test(sniff)) {
      const fullHtml = new TextDecoder().decode(buffer);
      const htmlCsv = htmlTableToCsv(fullHtml);
      if (htmlCsv) return htmlCsv;
    }

    try {
      const response = await customFetch<{ csv: string }>('/api/imports/extract', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({
          filename: file.name,
          fileBase64: arrayBufferToBase64(buffer),
          password: password || undefined,
        }),
      });
      return response.csv;
    } catch (err: any) {
      const code = err?.data?.code;
      if (code === 'PASSWORD_REQUIRED' || code === 'INVALID_PASSWORD') {
        throw new StatementPasswordError(code, err?.data?.error || err.message);
      }
      throw err;
    }
  }

  const text = new TextDecoder().decode(buffer);
  const htmlCsv = htmlTableToCsv(text);
  return htmlCsv ?? text;
}
