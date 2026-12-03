import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ban, Check, FileUp, Loader2, Lock, Plus, ShieldCheck, SlidersHorizontal, Trash2, Undo2 } from 'lucide-react';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { formatCurrency } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import {
  extractCandidateHeaders,
  parseStatementText,
  type ColumnMapping,
  type ParsedImportRow,
} from '@/lib/statement-parser';
import { extractStatementText, StatementPasswordError } from '@/lib/protected-statement';

type PreviewRow = {
  row: number;
  date: string;
  amount: number;
  type: string;
  description: string;
  category?: string | null;
  categorySource?: 'rule' | 'statement' | null;
  categoryEdited?: boolean;
  merchant?: string | null;
  reference?: string | null;
  occurrence?: number;
  duplicate: boolean;
  valid: boolean;
  skip?: boolean;
  fingerprint: string;
  reason?: string | null;
};
type Preview = { batchId: number; validRows: number; rows: PreviewRow[] };
type Account = { id: number; name: string; currency: string };
type ImportBatch = {
  id: number;
  filename: string;
  accountName: string;
  importedRows?: number;
  duplicateRows?: number;
  invalidRows?: number;
  status: string;
  createdAt: string;
};
type Category = { id: number; name: string; type: string };
type Rule = { id: number; name: string; field: string; operator: string; value: string; categoryId: number | null; merchant: string | null };

const PAGE_SIZE = 50;

function computePreviewValidCount(rows: PreviewRow[]): number {
  return rows.filter((row) => row.valid && !row.duplicate && !row.skip).length;
}

function validatePreviewRow(row: PreviewRow): { valid: boolean; reason: string | null } {
  const amount = Number(row.amount);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(row.date)) return { valid: false, reason: 'Invalid date' };
  if (!Number.isFinite(amount) || amount <= 0) return { valid: false, reason: 'Invalid amount' };
  if (!['income', 'expense'].includes(row.type)) return { valid: false, reason: 'Unknown type' };
  if (!row.description.trim()) return { valid: false, reason: 'Description is required' };
  return { valid: true, reason: null };
}

export function StatementImportPanel({
  active = true,
  onImported,
}: {
  active?: boolean;
  onImported?: () => void;
}) {
  const [rawText, setRawText] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [filePassword, setFilePassword] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [candidateHeaders, setCandidateHeaders] = useState<string[]>([]);
  const [showMapper, setShowMapper] = useState(false);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [rows, setRows] = useState<ParsedImportRow[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [fileName, setFileName] = useState('');
  const [accountId, setAccountId] = useState('');
  const [error, setError] = useState('');
  const [ignored, setIgnored] = useState(0);
  const [selectedRows, setSelectedRows] = useState<number[]>([]);
  const [bulkCategory, setBulkCategory] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'ready' | 'review' | 'duplicate' | 'skipped'>('all');
  const [page, setPage] = useState(0);
  const [showRules, setShowRules] = useState(false);
  const [ruleForm, setRuleForm] = useState({ name: '', field: 'description', operator: 'contains', value: '', categoryId: '', merchant: '' });

  const { toast } = useToast();
  const client = useQueryClient();
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => customFetch<Account[]>('/api/accounts', { responseType: 'json' }) });
  const categories = useQuery({ queryKey: ['categories'], queryFn: () => customFetch<Category[]>('/api/categories', { responseType: 'json' }) });
  const history = useQuery({ queryKey: ['imports'], queryFn: () => customFetch<ImportBatch[]>('/api/imports', { responseType: 'json' }), enabled: active });
  const rules = useQuery({ queryKey: ['categorization-rules'], queryFn: () => customFetch<Rule[]>('/api/rules', { responseType: 'json' }), enabled: active && showRules });

  const previewImport = useMutation({
    mutationFn: () =>
      customFetch<Preview>('/api/imports/preview', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({ accountId: Number(accountId), filename: fileName, rows }),
      }),
    onSuccess: (data) => {
      setPreview(data);
      setSelectedRows([]);
      setPage(0);
      setStatusFilter('all');
    },
    onError: (cause: Error) => setError(cause.message),
  });

  const commitImport = useMutation({
    mutationFn: () =>
      customFetch<{ imported: number; duplicatesSkipped: number; invalidSkipped: number; userSkipped?: number }>(
        `/api/imports/${preview!.batchId}/commit`,
        { method: 'POST', responseType: 'json', body: JSON.stringify({ rows: preview!.rows }) },
      ),
    onSuccess: (result) => {
      toast({
        title: `${result.imported} transactions imported`,
        description: `${result.duplicatesSkipped} duplicates and ${result.invalidSkipped + (result.userSkipped ?? 0)} skipped/invalid rows.`,
      });
      client.invalidateQueries();
      setRows([]);
      setRawText('');
      setPreview(null);
      setSelectedRows([]);
      setFileName('');
      setError('');
      setShowMapper(false);
      onImported?.();
    },
    onError: (cause: Error) => toast({ title: 'Import failed', description: cause.message, variant: 'destructive' }),
  });

  const undoImport = useMutation({
    mutationFn: (batch: ImportBatch) => customFetch<{ undone: number }>(`/api/imports/${batch.id}`, { method: 'DELETE', responseType: 'json' }),
    onSuccess: (result) => {
      client.invalidateQueries();
      toast({ title: 'Import undone', description: `${result.undone} imported transactions were removed from your ledger.` });
    },
    onError: (cause: Error) => toast({ title: 'Could not undo import', description: cause.message, variant: 'destructive' }),
  });

  const createRule = useMutation({
    mutationFn: () =>
      customFetch('/api/rules', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({
          ...ruleForm,
          categoryId: ruleForm.categoryId ? Number(ruleForm.categoryId) : null,
        }),
      }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['categorization-rules'] });
      setRuleForm({ name: '', field: 'description', operator: 'contains', value: '', categoryId: '', merchant: '' });
      toast({ title: 'Categorization rule saved' });
    },
    onError: (cause: Error) => toast({ title: 'Could not save rule', description: cause.message, variant: 'destructive' }),
  });

  const deleteRule = useMutation({
    mutationFn: (id: number) => customFetch(`/api/rules/${id}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['categorization-rules'] }),
    onError: (cause: Error) => toast({ title: 'Could not delete rule', description: cause.message, variant: 'destructive' }),
  });

  const summary = useMemo(
    () => ({
      ready: preview ? computePreviewValidCount(preview.rows) : 0,
      duplicates: preview?.rows.filter((row) => row.duplicate && !row.skip).length ?? 0,
      invalid: preview?.rows.filter((row) => !row.valid && !row.skip).length ?? 0,
      skipped: preview?.rows.filter((row) => row.skip).length ?? 0,
    }),
    [preview],
  );

  const filteredPreviewRows = useMemo(() => {
    if (!preview) return [];
    return preview.rows.filter((row) => {
      if (statusFilter === 'ready') return row.valid && !row.duplicate && !row.skip;
      if (statusFilter === 'review') return !row.valid && !row.skip;
      if (statusFilter === 'duplicate') return row.duplicate && !row.skip;
      if (statusFilter === 'skipped') return Boolean(row.skip);
      return true;
    });
  }, [preview, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredPreviewRows.length / PAGE_SIZE));
  const pagedRows = filteredPreviewRows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  const updatePreviewRow = (rowNumber: number, changes: Partial<PreviewRow>) =>
    setPreview((current) => {
      if (!current) return current;
      const coreChanged =
        changes.date !== undefined ||
        changes.amount !== undefined ||
        changes.description !== undefined ||
        changes.type !== undefined;

      const updatedRows = current.rows.map((row) => {
        if (row.row !== rowNumber) return row;
        const next: PreviewRow = {
          ...row,
          ...changes,
          categoryEdited: changes.category !== undefined ? true : row.categoryEdited,
          duplicate: coreChanged ? false : row.duplicate,
        };
        const check = validatePreviewRow(next);
        next.valid = check.valid;
        next.reason = check.reason;
        return next;
      });
      return { ...current, rows: updatedRows, validRows: computePreviewValidCount(updatedRows) };
    });

  const applyCategoryToSelected = () => {
    setPreview((current) => {
      if (!current) return current;
      const updatedRows = current.rows.map((row) =>
        selectedRows.includes(row.row)
          ? {
              ...row,
              category: bulkCategory === '__uncategorized__' ? null : bulkCategory,
              categoryEdited: true,
            }
          : row,
      );
      return { ...current, rows: updatedRows, validRows: computePreviewValidCount(updatedRows) };
    });
    setSelectedRows([]);
    setBulkCategory('');
  };

  const setSelectedSkipped = (skip: boolean) => {
    setPreview((current) => {
      if (!current) return current;
      const updatedRows = current.rows.map((row) =>
        selectedRows.includes(row.row) ? { ...row, skip } : row,
      );
      return { ...current, rows: updatedRows, validRows: computePreviewValidCount(updatedRows) };
    });
    setSelectedRows([]);
  };

  const runParse = (text: string, customMap?: ColumnMapping) => {
    setError('');
    setRows([]);
    setPreview(null);
    setIgnored(0);
    try {
      const result = parseStatementText(text, customMap);
      setRows(result.rows);
      setIgnored(result.ignored);
      setShowMapper(false);
    } catch (cause) {
      setShowMapper(true);
      setError(cause instanceof Error ? cause.message : 'Could not read this statement.');
    }
  };

  const processSelectedFile = async (file: File, password?: string) => {
    setError('');
    setRows([]);
    setPreview(null);
    setIgnored(0);
    setRawText('');
    setCandidateHeaders([]);
    setMapping({});
    setShowMapper(false);
    setExtracting(true);
    try {
      const text = await extractStatementText(file, password);
      setNeedsPassword(false);
      setFilePassword('');
      setRawText(text);
      setCandidateHeaders(extractCandidateHeaders(text));
      runParse(text);
    } catch (cause) {
      if (cause instanceof StatementPasswordError) {
        setNeedsPassword(true);
        setError(cause.message);
      } else {
        setNeedsPassword(false);
        setError(cause instanceof Error ? cause.message : 'Could not read this statement.');
      }
    } finally {
      setExtracting(false);
    }
  };

  const chooseFile = async (file?: File) => {
    setError('');
    setRows([]);
    setPreview(null);
    setFileName('');
    setSelectedFile(null);
    setNeedsPassword(false);
    setFilePassword('');
    setIgnored(0);
    setRawText('');
    setCandidateHeaders([]);
    setMapping({});
    setShowMapper(false);
    if (!file) return;
    if (!/\.(csv|tsv|txt|xlsx|xls|pdf|zip)$/i.test(file.name) || file.size > 3.5 * 1024 * 1024) {
      setError('Choose a CSV, TSV, Excel (.xlsx/.xls), PDF, or ZIP statement file smaller than 3.5 MB.');
      return;
    }
    setFileName(file.name);
    setSelectedFile(file);
    await processSelectedFile(file);
  };

  const usableRows = rows.filter((row) => row.valid && row.type);
  const totals = usableRows.reduce(
    (sum, row) => ({ ...sum, [row.type!]: sum[row.type!] + row.amount }),
    { income: 0, expense: 0 },
  );
  const selectedAccount = accounts.data?.find((account) => String(account.id) === accountId);

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-medium">
            <ShieldCheck className="h-4 w-4 text-primary" />
            Private bank &amp; UPI statement import
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setShowRules((v) => !v)}>
            <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
            {showRules ? 'Hide rules' : 'Auto-categorize rules'}
          </Button>
        </div>
        <p className="mt-1 text-muted-foreground">
          Supports Union Bank of India, Paytm, PhonePe, HDFC, SBI, ICICI in CSV, TSV, Excel (.xlsx/.xls), PDF, or ZIP — including password-protected statements. Passwords stay in memory only to unlock the file.
        </p>
      </div>

      {showRules && (
        <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Auto-categorization rules</h3>
            <span className="text-xs text-muted-foreground">Applied automatically on preview &amp; live alerts</span>
          </div>
          <div className="grid gap-2 sm:grid-cols-5">
            <Input placeholder="Rule name" value={ruleForm.name} onChange={(e) => setRuleForm((p) => ({ ...p, name: e.target.value }))} />
            <Select value={ruleForm.operator} onValueChange={(operator) => setRuleForm((p) => ({ ...p, operator }))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="contains">Contains</SelectItem>
                <SelectItem value="starts_with">Starts with</SelectItem>
                <SelectItem value="equals">Equals</SelectItem>
              </SelectContent>
            </Select>
            <Input placeholder="Match text (e.g. SWIGGY)" value={ruleForm.value} onChange={(e) => setRuleForm((p) => ({ ...p, value: e.target.value }))} />
            <Select value={ruleForm.categoryId} onValueChange={(categoryId) => setRuleForm((p) => ({ ...p, categoryId }))}>
              <SelectTrigger><SelectValue placeholder="Category" /></SelectTrigger>
              <SelectContent>
                {(categories.data ?? []).map((cat) => (
                  <SelectItem key={cat.id} value={String(cat.id)}>{cat.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button type="button" size="sm" disabled={!ruleForm.name.trim() || !ruleForm.value.trim() || createRule.isPending} onClick={() => createRule.mutate()}>
              <Plus className="mr-1 h-3.5 w-3.5" /> Add rule
            </Button>
          </div>
          {(rules.data ?? []).length > 0 && (
            <div className="flex flex-wrap gap-2">
              {rules.data!.map((rule) => (
                <span key={rule.id} className="inline-flex items-center gap-2 rounded-full border bg-background px-3 py-1 text-xs">
                  <span>{rule.name}: {rule.operator} &ldquo;{rule.value}&rdquo;</span>
                  <button type="button" aria-label={`Delete rule ${rule.name}`} className="text-muted-foreground hover:text-destructive" onClick={() => deleteRule.mutate(rule.id)}>
                    <Trash2 className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="statement-file">Statement file (.csv, .xlsx, .xls, .pdf, .zip)</Label>
          <input
            id="statement-file"
            type="file"
            accept=".csv,.tsv,.txt,.xlsx,.xls,.pdf,.zip,text/csv,application/pdf,application/zip,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
            onChange={(e) => void chooseFile(e.target.files?.[0])}
            className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-primary/10 file:px-3 file:py-2 file:text-primary"
          />
          {fileName && <p className="text-xs text-muted-foreground">{extracting ? `Reading ${fileName}…` : `${fileName} · ${rows.length} rows parsed`}</p>}
        </div>
        <div className="space-y-2">
          <Label>Save to account</Label>
          <Select value={accountId} onValueChange={(value) => { setAccountId(value); setPreview(null); }}>
            <SelectTrigger><SelectValue placeholder="Choose an account" /></SelectTrigger>
            <SelectContent>
              {(accounts.data ?? []).map((account) => (
                <SelectItem key={account.id} value={String(account.id)}>{account.name} · {account.currency}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {needsPassword && selectedFile && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (filePassword) void processSelectedFile(selectedFile, filePassword);
          }}
          className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4"
        >
          <div className="flex items-center gap-2 text-sm font-medium">
            <Lock className="h-4 w-4 text-amber-400" />
            Unlock password-protected statement ({selectedFile.name})
          </div>
          <p className="text-xs text-muted-foreground">
            Union Bank tip: PDF statements typically use the first 4 letters of your name in UPPERCASE + DDMM of birth (e.g. <code>RAHU0106</code>), or your Customer ID / Account Number.
          </p>
          <div className="flex flex-wrap gap-2">
            <Input
              type="password"
              value={filePassword}
              onChange={(e) => setFilePassword(e.target.value)}
              placeholder="Enter statement password"
              className="max-w-xs"
              autoFocus
            />
            <Button type="submit" disabled={!filePassword || extracting}>
              {extracting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Unlock &amp; parse
            </Button>
          </div>
        </form>
      )}

      {showMapper && candidateHeaders.length > 0 && (
        <div className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4">
          <p className="text-xs font-medium">Map columns manually from detected headers:</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {([
              ['date', 'Date column *'],
              ['description', 'Details / Particulars *'],
              ['amount', 'Amount column'],
              ['debit', 'Debit / Withdrawal'],
              ['credit', 'Credit / Deposit'],
              ['type', 'Type (Cr/Dr)'],
            ] as const).map(([key, label]) => (
              <div key={key} className="space-y-1">
                <Label className="text-xs">{label}</Label>
                <Select value={mapping[key] ?? '__auto__'} onValueChange={(val) => setMapping((p) => ({ ...p, [key]: val === '__auto__' ? undefined : val }))}>
                  <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Auto" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__auto__">Auto / None</SelectItem>
                    {candidateHeaders.filter(Boolean).map((header) => (
                      <SelectItem key={`${key}-${header}`} value={header}>{header}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
          <Button type="button" size="sm" onClick={() => runParse(rawText, mapping)}>Apply column mapping</Button>
        </div>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

      {rows.length > 0 && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-xl bg-muted/50 p-3">
              <p className="text-xs text-muted-foreground">Money received</p>
              <p className="font-mono font-semibold">{formatCurrency(totals.income, selectedAccount?.currency ?? 'INR')}</p>
            </div>
            <div className="rounded-xl bg-muted/50 p-3">
              <p className="text-xs text-muted-foreground">Money spent</p>
              <p className="font-mono font-semibold">{formatCurrency(totals.expense, selectedAccount?.currency ?? 'INR')}</p>
            </div>
          </div>
          {ignored > 0 && (
            <p className="text-xs text-muted-foreground">
              {ignored} failed, pending, or opening/closing summary rows were automatically ignored.
            </p>
          )}
          {!preview ? (
            <div className="flex justify-end">
              <Button onClick={() => { setError(''); previewImport.mutate(); }} disabled={!accountId || previewImport.isPending}>
                {previewImport.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Preview {rows.length} transactions
              </Button>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <Stat label="Ready to import" value={summary.ready} />
                <Stat label="Duplicates skipped" value={summary.duplicates} />
                <Stat label="Needs review" value={summary.invalid} />
                <Stat label="Excluded by you" value={summary.skipped} />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {([
                    ['all', `All (${preview.rows.length})`],
                    ['ready', `Ready (${summary.ready})`],
                    ['review', `Needs review (${summary.invalid})`],
                    ['duplicate', `Duplicates (${summary.duplicates})`],
                    ['skipped', `Skipped (${summary.skipped})`],
                  ] as const).map(([key, label]) => (
                    <Button
                      key={key}
                      type="button"
                      size="sm"
                      variant={statusFilter === key ? 'default' : 'outline'}
                      className="h-7 text-xs"
                      onClick={() => { setStatusFilter(key); setPage(0); }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <span className="text-xs text-muted-foreground">
                  Page {page + 1} of {totalPages}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 p-2">
                <span className="text-xs text-muted-foreground">{selectedRows.length} selected</span>
                <Select value={bulkCategory} onValueChange={setBulkCategory}>
                  <SelectTrigger className="h-8 w-52"><SelectValue placeholder="Assign category to selected" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__uncategorized__">Uncategorized</SelectItem>
                    {categories.data?.map((category) => (
                      <SelectItem key={category.id} value={category.name}>{category.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button size="sm" variant="outline" disabled={!selectedRows.length || !bulkCategory} onClick={applyCategoryToSelected}>
                  Apply category
                </Button>
                <Button size="sm" variant="outline" disabled={!selectedRows.length} onClick={() => setSelectedSkipped(true)}>
                  Skip selected
                </Button>
                <Button size="sm" variant="outline" disabled={!selectedRows.length} onClick={() => setSelectedSkipped(false)}>
                  Include selected
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedRows(preview.rows.filter((row) => !row.duplicate && row.valid && !row.skip).map((row) => row.row))}
                >
                  Select ready rows
                </Button>
              </div>

              <div className="max-h-80 overflow-auto rounded-xl border">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-muted">
                    <tr>
                      <th className="p-2">
                        <Checkbox
                          aria-label="Select visible preview rows"
                          checked={pagedRows.length > 0 && pagedRows.every((row) => selectedRows.includes(row.row))}
                          onCheckedChange={(checked) => {
                            const visible = pagedRows.map((row) => row.row);
                            setSelectedRows((current) =>
                              checked ? [...new Set([...current, ...visible])] : current.filter((id) => !visible.includes(id)),
                            );
                          }}
                        />
                      </th>
                      <th className="p-2">Date</th>
                      <th className="p-2">Details</th>
                      <th className="p-2">Type</th>
                      <th className="p-2">Category</th>
                      <th className="p-2 text-right">Amount</th>
                      <th className="p-2 text-right">Status</th>
                      <th className="p-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedRows.map((row) => (
                      <tr key={row.row} className={`border-t ${row.skip ? 'opacity-50' : ''}`}>
                        <td className="p-2">
                          <Checkbox
                            aria-label={`Select imported row ${row.row}`}
                            checked={selectedRows.includes(row.row)}
                            onCheckedChange={(checked) =>
                              setSelectedRows((current) =>
                                checked ? [...new Set([...current, row.row])] : current.filter((id) => id !== row.row),
                              )
                            }
                          />
                        </td>
                        <td className="p-1">
                          <Input
                            aria-label={`Date for row ${row.row}`}
                            type="date"
                            value={row.date}
                            onChange={(e) => updatePreviewRow(row.row, { date: e.target.value })}
                            className="h-8 min-w-32 px-1 text-[11px]"
                          />
                        </td>
                        <td className="p-1">
                          <Input
                            aria-label={`Description for row ${row.row}`}
                            value={row.description}
                            onChange={(e) => updatePreviewRow(row.row, { description: e.target.value })}
                            className="h-8 min-w-36 px-2 text-[11px]"
                          />
                        </td>
                        <td className="p-1">
                          <Select value={row.type === 'income' ? 'income' : 'expense'} onValueChange={(type) => updatePreviewRow(row.row, { type })}>
                            <SelectTrigger aria-label={`Type for row ${row.row}`} className="h-8 min-w-24 px-2 text-[11px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="expense">Expense</SelectItem>
                              <SelectItem value="income">Income</SelectItem>
                            </SelectContent>
                          </Select>
                        </td>
                        <td className="p-1">
                          <Select
                            value={row.category || '__uncategorized__'}
                            onValueChange={(category) =>
                              updatePreviewRow(row.row, { category: category === '__uncategorized__' ? null : category })
                            }
                          >
                            <SelectTrigger aria-label={`Category for row ${row.row}`} className="h-8 min-w-32 px-1 text-[11px]">
                              <SelectValue placeholder="Category" />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__uncategorized__">Uncategorized</SelectItem>
                              {categories.data
                                ?.filter((category) => category.type === 'both' || category.type === row.type)
                                .map((category) => (
                                  <SelectItem key={category.id} value={category.name}>{category.name}</SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                        </td>
                        <td className="p-1">
                          <Input
                            aria-label={`Amount for row ${row.row}`}
                            type="number"
                            min="0.01"
                            step="0.01"
                            value={Number(row.amount) || ''}
                            onChange={(e) => updatePreviewRow(row.row, { amount: Number(e.target.value) })}
                            className="h-8 min-w-28 px-2 text-right text-[11px]"
                          />
                        </td>
                        <td className="p-2 text-right whitespace-nowrap">
                          {row.skip ? 'Skipped' : row.duplicate ? 'Duplicate' : !row.valid ? row.reason || 'Invalid' : 'Ready'}
                        </td>
                        <td className="p-1 text-right">
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            aria-label={row.skip ? `Include row ${row.row}` : `Skip row ${row.row}`}
                            onClick={() => updatePreviewRow(row.row, { skip: !row.skip })}
                          >
                            {row.skip ? <Check className="h-3.5 w-3.5 text-primary" /> : <Ban className="h-3.5 w-3.5 text-muted-foreground" />}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {totalPages > 1 && (
                <div className="flex items-center justify-end gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                    Previous
                  </Button>
                  <Button type="button" size="sm" variant="outline" disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)}>
                    Next
                  </Button>
                </div>
              )}

              <div className="flex justify-between">
                <Button variant="outline" onClick={() => setPreview(null)}>Back</Button>
                <Button onClick={() => commitImport.mutate()} disabled={!summary.ready || commitImport.isPending}>
                  {commitImport.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {commitImport.isPending ? 'Importing…' : `Import ${summary.ready} transactions`}
                </Button>
              </div>
            </>
          )}
        </>
      )}

      <section className="border-t pt-4">
        <h3 className="text-sm font-semibold">Recent imports</h3>
        <div className="mt-2 space-y-2">
          {history.data
            ?.filter((batch) => ['completed', 'undone'].includes(batch.status))
            .slice(0, 5)
            .map((batch) => (
              <div key={batch.id} className="flex items-center gap-3 rounded-lg bg-muted/40 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{batch.filename}</p>
                  <p className="text-xs text-muted-foreground">
                    {batch.accountName} · {batch.importedRows ?? 0} imported · {new Date(batch.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <span className="text-xs capitalize text-muted-foreground">{batch.status}</span>
                {batch.status === 'completed' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={undoImport.isPending}
                    onClick={() => {
                      if (confirm(`Undo this import and remove its ${batch.importedRows ?? 0} transactions?`)) undoImport.mutate(batch);
                    }}
                  >
                    <Undo2 className="mr-1 h-3.5 w-3.5" />Undo
                  </Button>
                )}
              </div>
            ))}
          {!history.isLoading && !history.data?.some((batch) => ['completed', 'undone'].includes(batch.status)) && (
            <p className="text-xs text-muted-foreground">Your completed imports will appear here.</p>
          )}
        </div>
      </section>
    </div>
  );
}

export function PaytmStatementImport() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <FileUp className="mr-2 h-4 w-4" />Import statement
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl">
          <DialogHeader>
            <DialogTitle>Import bank or UPI statement</DialogTitle>
            <DialogDescription>Review, categorize, and deduplicate transactions before adding them to your ledger.</DialogDescription>
          </DialogHeader>
          <StatementImportPanel active={open} onImported={() => setOpen(false)} />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl bg-muted/50 p-3 text-center">
      <p className="text-xl font-bold">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
