import { useState } from 'react';
import { useListTransactions, useListCategories, Transaction } from '@workspace/api-client-react';
import { FileText, Download, TrendingUp, Calendar, FileSpreadsheet, FileJson, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { formatCurrency } from '@/lib/utils';
import { format, startOfMonth, endOfMonth, startOfYear, endOfYear, subMonths, subDays } from 'date-fns';
import { useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { useToast } from '@/hooks/use-toast';

type Period = 'this-month' | 'last-month' | 'last-3-months' | 'this-year' | 'all-time';
type Account = { id: number; name: string; currency: string };

function toDateStr(d: Date) {
  return format(d, 'yyyy-MM-dd');
}

function getPeriodDates(period: Period): { from: string; to: string; label: string } {
  const now = new Date();
  switch (period) {
    case 'this-month':
      return { from: toDateStr(startOfMonth(now)), to: toDateStr(endOfMonth(now)), label: format(now, 'MMMM yyyy') };
    case 'last-month': {
      const last = subMonths(now, 1);
      return { from: toDateStr(startOfMonth(last)), to: toDateStr(endOfMonth(last)), label: format(last, 'MMMM yyyy') };
    }
    case 'last-3-months':
      return { from: toDateStr(subDays(now, 89)), to: toDateStr(now), label: 'Last 90 days' };
    case 'this-year':
      return { from: toDateStr(startOfYear(now)), to: toDateStr(endOfYear(now)), label: `Year ${now.getFullYear()}` };
    case 'all-time':
      return { from: '2000-01-01', to: toDateStr(now), label: 'All Time' };
  }
}

export default function Reports() {
  const { toast } = useToast();
  const [period, setPeriod] = useState<Period>('this-month');
  const [accountId, setAccountId] = useState<string>('all');
  const [category, setCategory] = useState<string>('all');
  const [downloading, setDownloading] = useState<'csv' | 'pdf' | 'json' | null>(null);
  const { from, to, label } = getPeriodDates(period);

  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => customFetch<Account[]>('/api/accounts', { responseType: 'json' }) });
  const { data: categories = [] } = useListCategories();

  const { data: txData, isLoading } = useListTransactions({
    dateFrom: from,
    dateTo: to,
    category: category !== 'all' ? category : undefined,
    limit: 10,
  });

  const paramsObj: Record<string, string> = { dateFrom: from, dateTo: to };
  if (accountId !== 'all') paramsObj.accountId = accountId;
  if (category !== 'all') paramsObj.category = category;
  const queryString = new URLSearchParams(paramsObj).toString();

  const { data: report } = useQuery({
    queryKey: ['report-summary', from, to, accountId, category],
    queryFn: () => customFetch<any>(`/api/reports/summary?${queryString}`, { responseType: 'json' }),
  });

  const transactions: Transaction[] = txData?.data || [];
  const total = report?.transactionCount ?? txData?.total ?? 0;

  const income = report?.income ?? 0;
  const expense = report?.expense ?? 0;
  const savings = income - expense;
  const topCategories: [string, number][] = (report?.categories ?? []).slice(0, 5).map((item: any) => [item.category, item.amount]);
  const taxDeductible = report?.taxDeductible ?? 0;

  const selectedAccount = (accounts.data ?? []).find((a) => String(a.id) === accountId);
  const currency = selectedAccount?.currency ?? report?.currencyBreakdown?.[0]?.currency ?? 'INR';

  const downloadAuthenticatedFile = async (kind: 'csv' | 'pdf') => {
    setDownloading(kind);
    try {
      const endpoint = kind === 'csv' ? `/api/reports/export.csv?${queryString}` : `/api/reports/statement.pdf?${queryString}`;
      const blob = await customFetch<Blob>(endpoint, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = kind === 'csv'
        ? `finance-intelli-${label.replace(/\s+/g, '-').toLowerCase()}.csv`
        : `finance-intelli-statement-${label.replace(/\s+/g, '-').toLowerCase()}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({ title: 'Download failed', description: err instanceof Error ? err.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setDownloading(null);
    }
  };

  const downloadJsonSummary = async () => {
    setDownloading('json');
    try {
      const listQs = new URLSearchParams({
        dateFrom: from,
        dateTo: to,
        limit: '5000',
        ...(accountId !== 'all' ? { accountId } : {}),
        ...(category !== 'all' ? { category } : {}),
      }).toString();
      const fullTx = await customFetch<{ data: Transaction[] }>(`/api/transactions?${listQs}`, { responseType: 'json' });
      const blob = new Blob(
        [JSON.stringify({ exportedAt: new Date().toISOString(), period: label, from, to, summary: report, transactions: fullTx.data }, null, 2)],
        { type: 'application/json' },
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `finance-intelli-${label.replace(/\s+/g, '-').toLowerCase()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({ title: 'JSON export failed', description: err instanceof Error ? err.message : 'Try again.', variant: 'destructive' });
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="max-w-4xl space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-bold tracking-tight">Reports</h1>
          <p className="text-muted-foreground mt-1">Generate and export your financial statements.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={accountId} onValueChange={setAccountId}>
            <SelectTrigger className="w-44 glass-card border-none">
              <SelectValue placeholder="All accounts" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All accounts</SelectItem>
              {(accounts.data ?? []).map((acc) => (
                <SelectItem key={acc.id} value={String(acc.id)}>{acc.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="w-40 glass-card border-none">
              <SelectValue placeholder="All categories" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              {categories.map((cat) => (
                <SelectItem key={cat.id} value={cat.name}>{cat.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={period} onValueChange={(v) => setPeriod(v as Period)}>
            <SelectTrigger className="w-44 glass-card border-none">
              <Calendar className="w-4 h-4 mr-2 text-muted-foreground" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="this-month">This Month</SelectItem>
              <SelectItem value="last-month">Last Month</SelectItem>
              <SelectItem value="last-3-months">Last 90 Days</SelectItem>
              <SelectItem value="this-year">This Year</SelectItem>
              <SelectItem value="all-time">All Time</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="text-sm text-muted-foreground">
        Showing data for: <span className="text-foreground font-medium">{label}</span> ({total} transactions)
      </div>

      {report?.hasMixedCurrencies ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {report.currencyBreakdown.map((group: any) => (
            <div key={group.currency} className="glass-card rounded-2xl p-5">
              <p className="text-sm font-semibold">{group.currency} activity</p>
              <div className="mt-3 grid grid-cols-3 gap-2">
                <Small label="Income" value={formatCurrency(group.income, group.currency)} />
                <Small label="Expenses" value={formatCurrency(group.expense, group.currency)} />
                <Small label="Saved" value={formatCurrency(group.savings, group.currency)} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[
            { label: 'Income', value: income, color: 'text-emerald-400', bg: 'bg-emerald-500/10' },
            { label: 'Expense', value: expense, color: 'text-rose-400', bg: 'bg-rose-500/10' },
            { label: 'Net Savings', value: savings, color: savings >= 0 ? 'text-blue-400' : 'text-rose-400', bg: 'bg-blue-500/10' },
            { label: 'Tax Deductible', value: taxDeductible, color: 'text-amber-400', bg: 'bg-amber-500/10' },
          ].map((card) => (
            <div key={card.label} className={`glass-card rounded-2xl p-5 ${card.bg} border border-white/5`}>
              <div className="text-xs text-muted-foreground mb-2">{card.label}</div>
              <div className={`text-xl font-mono font-bold ${card.color}`}>{formatCurrency(card.value, currency)}</div>
            </div>
          ))}
        </div>
      )}

      {!report?.hasMixedCurrencies && topCategories.length > 0 && (
        <div className="glass-card rounded-2xl p-6">
          <h3 className="font-semibold mb-4 flex items-center gap-2">
            <TrendingUp className="w-5 h-5 text-primary" /> Top Spending Categories
          </h3>
          <div className="space-y-3">
            {topCategories.map(([cat, amt]) => (
              <div key={cat} className="flex items-center gap-4">
                <div className="w-32 text-sm text-muted-foreground truncate">{cat}</div>
                <div className="flex-1 h-2 bg-muted rounded-full overflow-hidden">
                  <div className="h-full bg-primary/70 rounded-full" style={{ width: `${expense > 0 ? (amt / expense) * 100 : 0}%` }} />
                </div>
                <div className="w-24 text-sm font-mono text-right">{formatCurrency(amt, currency)}</div>
                <div className="w-12 text-xs text-muted-foreground text-right">{expense > 0 ? `${((amt / expense) * 100).toFixed(0)}%` : '—'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="glass-card rounded-2xl p-6 border-l-4 border-l-primary">
          <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center mb-4">
            <FileSpreadsheet className="w-6 h-6 text-primary" />
          </div>
          <h3 className="text-lg font-semibold mb-1">Export CSV</h3>
          <p className="text-muted-foreground text-xs mb-6">
            Spreadsheet export for Excel or Google Sheets ({total} rows).
          </p>
          <Button className="w-full" disabled={isLoading || total === 0 || downloading !== null} onClick={() => void downloadAuthenticatedFile('csv')}>
            {downloading === 'csv' ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2" />}
            Download CSV
          </Button>
        </div>

        <div className="glass-card rounded-2xl p-6 border-l-4 border-l-emerald-500">
          <div className="w-12 h-12 rounded-full bg-emerald-500/10 flex items-center justify-center mb-4">
            <FileText className="w-6 h-6 text-emerald-500" />
          </div>
          <h3 className="text-lg font-semibold mb-1">PDF Statement</h3>
          <p className="text-muted-foreground text-xs mb-6">
            Print-ready statement generated from server-verified data.
          </p>
          <Button className="w-full" variant="secondary" disabled={isLoading || total === 0 || downloading !== null} onClick={() => void downloadAuthenticatedFile('pdf')}>
            {downloading === 'pdf' ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2" />}
            Download PDF
          </Button>
        </div>

        <div className="glass-card rounded-2xl p-6 border-l-4 border-l-blue-500">
          <div className="w-12 h-12 rounded-full bg-blue-500/10 flex items-center justify-center mb-4">
            <FileJson className="w-6 h-6 text-blue-400" />
          </div>
          <h3 className="text-lg font-semibold mb-1">Period JSON</h3>
          <p className="text-muted-foreground text-xs mb-6">
            Structured summary + filtered transactions for backups or scripts.
          </p>
          <Button className="w-full" variant="outline" disabled={isLoading || total === 0 || downloading !== null} onClick={() => void downloadJsonSummary()}>
            {downloading === 'json' ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Download className="w-4 h-4 mr-2" />}
            Download JSON
          </Button>
        </div>
      </div>

      {transactions.length > 0 && (
        <div className="glass-card rounded-2xl p-6">
          <h3 className="font-semibold mb-4">Preview ({Math.min(10, transactions.length)} of {total})</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border/50 text-muted-foreground">
                  <th className="text-left pb-3 font-medium">Date</th>
                  <th className="text-left pb-3 font-medium">Description</th>
                  <th className="text-left pb-3 font-medium">Category</th>
                  <th className="text-right pb-3 font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {transactions.slice(0, 10).map((tx) => (
                  <tr key={tx.id} className="border-b border-border/20 last:border-0">
                    <td className="py-2.5 text-muted-foreground">{tx.date}</td>
                    <td className="py-2.5 max-w-[160px] truncate">{tx.description || '—'}</td>
                    <td className="py-2.5 text-muted-foreground">{tx.category || '—'}</td>
                    <td className={`py-2.5 text-right font-mono font-medium ${tx.type === 'income' ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {tx.type === 'income' ? '+' : '-'}{formatCurrency(tx.amount, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Small({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-muted/40 p-2">
      <p className="text-[10px] text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-mono text-xs font-semibold">{value}</p>
    </div>
  );
}
