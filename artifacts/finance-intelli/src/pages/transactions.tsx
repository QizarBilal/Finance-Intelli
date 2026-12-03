import { useState, useEffect } from 'react';
import { DatePicker } from '@/components/ui/date-picker';
import {
  useDeleteTransaction,
  useCreateTransaction,
  useUpdateTransaction,
  useListCategories,
  useCreateCategory,
  Transaction,
} from '@workspace/api-client-react';
import {
  Plus, Search, Filter, ArrowUpRight, ArrowDownRight, Wallet,
  MoreHorizontal, Edit, Trash2, Calendar as CalendarIcon, Tag, Landmark, ArrowUpDown, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatCurrency, formatDate } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { PaytmStatementImport } from '@/components/PaytmStatementImport';
import { getApiErrorMessage } from '@/lib/api-client';

type AccountSummary = { id: number; name: string; currency: string; currentBalance: number };
type TxRow = Transaction & { accountId?: number; direction?: string; merchant?: string | null; status?: string };

function currencyGlyph(currency: string): string {
  try {
    return (0).toLocaleString('en-IN', { style: 'currency', currency, minimumFractionDigits: 0, maximumFractionDigits: 0 }).replace(/[\d\s.,]/g, '') || currency;
  } catch {
    return currency;
  }
}

export default function Transactions() {
  const searchParams = new URLSearchParams(window.location.search);
  const isNew = searchParams.get('new') === 'true';
  const prefillDate = searchParams.get('date');
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [searchTerm, setSearchParams] = useState('');
  const [filterType, setFilterType] = useState<string>('all');
  const [filterAccountId, setFilterAccountId] = useState<string>('all');
  const [filterCategory, setFilterCategory] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [sortBy, setSortBy] = useState<'date' | 'amount' | 'category'>('date');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [displayLimit, setDisplayLimit] = useState(50);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkType, setBulkType] = useState('__keep__');
  const [bulkCategory, setBulkCategory] = useState('__keep__');
  const [bulkStatus, setBulkStatus] = useState('__keep__');
  const [bulkSaving, setBulkSaving] = useState(false);

  const { data: categories = [] } = useListCategories();
  const { data: accounts = [] } = useQuery({
    queryKey: ['accounts'],
    queryFn: () => customFetch<AccountSummary[]>('/api/accounts', { responseType: 'json' }),
    staleTime: 30_000,
  });

  const accountMap = new Map(accounts.map((acc) => [acc.id, acc]));

  const queryParams: Record<string, string | number> = {
    limit: displayLimit,
    sortBy,
    sortOrder,
  };
  if (searchTerm) queryParams.search = searchTerm;
  if (filterType !== 'all') queryParams.type = filterType;
  if (filterAccountId !== 'all') queryParams.accountId = Number(filterAccountId);
  if (filterCategory !== 'all') queryParams.category = filterCategory;
  if (dateFrom) queryParams.dateFrom = dateFrom;
  if (dateTo) queryParams.dateTo = dateTo;

  const { data: transactions, isLoading } = useQuery({
    queryKey: ['/api/transactions', queryParams],
    queryFn: () => {
      const qs = new URLSearchParams(
        Object.entries(queryParams).map(([k, v]) => [k, String(v)]),
      ).toString();
      return customFetch<{ data: TxRow[]; total: number }>(`/api/transactions?${qs}`, { responseType: 'json' });
    },
  });

  const deleteTx = useDeleteTransaction();
  const [isFormOpen, setIsFormOpen] = useState(isNew);
  const [editingTx, setEditingTx] = useState<TxRow | null>(null);

  const handleDelete = (tx: TxRow) => {
    const prompt = tx.type === 'transfer'
      ? 'Delete this transfer? Both linked account entries will be removed.'
      : 'Are you sure you want to delete this transaction?';
    if (!confirm(prompt)) return;
    deleteTx.mutate(
      { id: tx.id },
      {
        onSuccess: () => {
          toast({ title: tx.type === 'transfer' ? 'Transfer deleted' : 'Transaction deleted' });
          queryClient.invalidateQueries();
        },
        onError: (err) => {
          toast({ title: 'Delete failed', description: getApiErrorMessage(err, 'Could not delete transaction.'), variant: 'destructive' });
        },
      },
    );
  };

  const openCreate = () => {
    setEditingTx(null);
    setIsFormOpen(true);
  };
  const openEdit = (tx: TxRow) => {
    setEditingTx(tx);
    setIsFormOpen(true);
  };
  const closeForm = () => {
    setIsFormOpen(false);
    setEditingTx(null);
  };

  const hasActiveFilters =
    Boolean(searchTerm) || filterType !== 'all' || filterAccountId !== 'all' || filterCategory !== 'all' || Boolean(dateFrom) || Boolean(dateTo);

  const clearFilters = () => {
    setSearchParams('');
    setFilterType('all');
    setFilterAccountId('all');
    setFilterCategory('all');
    setDateFrom('');
    setDateTo('');
    setDisplayLimit(50);
    setSelectedIds([]);
  };

  const visibleIds = transactions?.data?.filter((tx) => tx.type !== 'transfer').map((tx) => tx.id) ?? [];
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));

  const applyBulkEdit = async () => {
    setBulkSaving(true);
    try {
      const body: { ids: number[]; type?: string; category?: string | null; status?: string } = { ids: selectedIds };
      if (bulkType !== '__keep__') body.type = bulkType;
      if (bulkCategory !== '__keep__') body.category = bulkCategory === '__uncategorized__' ? null : bulkCategory;
      if (bulkStatus !== '__keep__') body.status = bulkStatus;
      const result = await customFetch<{ updated: number }>('/api/transactions/bulk', { method: 'PATCH', responseType: 'json', body: JSON.stringify(body) });
      toast({ title: `${result.updated} transactions updated` });
      setSelectedIds([]);
      setBulkCategory('__keep__');
      setBulkType('__keep__');
      setBulkStatus('__keep__');
      queryClient.invalidateQueries();
    } catch (error) {
      toast({ title: 'Bulk update failed', description: error instanceof Error ? error.message : 'Refresh and try again.', variant: 'destructive' });
    } finally {
      setBulkSaving(false);
    }
  };

  const applyBulkDelete = async () => {
    if (!confirm(`Delete ${selectedIds.length} selected transaction(s)?`)) return;
    setBulkSaving(true);
    try {
      const result = await customFetch<{ deleted: number }>('/api/transactions/bulk-delete', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({ ids: selectedIds }),
      });
      toast({ title: `${result.deleted} transactions deleted` });
      setSelectedIds([]);
      queryClient.invalidateQueries();
    } catch (error) {
      toast({ title: 'Bulk delete failed', description: error instanceof Error ? error.message : 'Refresh and try again.', variant: 'destructive' });
    } finally {
      setBulkSaving(false);
    }
  };

  const rows = transactions?.data ?? [];
  const loadedCurrencies = new Set(rows.map((r) => (r.accountId ? accountMap.get(r.accountId)?.currency : undefined) ?? 'INR'));
  const singleCurrency = loadedCurrencies.size <= 1 ? ([...loadedCurrencies][0] ?? 'INR') : null;
  const loadedSummary = rows.reduce(
    (acc, r) => {
      if (r.type === 'income') acc.income += Number(r.amount);
      if (r.type === 'expense') acc.expense += Number(r.amount);
      return acc;
    },
    { income: 0, expense: 0 },
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-bold tracking-tight">Transactions</h1>
          <p className="text-muted-foreground mt-1">Manage your income, expenses, and transfers.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <PaytmStatementImport />
          <Button onClick={openCreate}>
            <Plus className="w-4 h-4 mr-2" /> Add Transaction
          </Button>
        </div>
      </div>

      <div className="space-y-3">
        <div className="flex flex-col lg:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
            <Input
              placeholder="Search descriptions, merchants, categories..."
              className="pl-9 glass-card border-none bg-card/40"
              value={searchTerm}
              onChange={(e) => { setSearchParams(e.target.value); setDisplayLimit(50); setSelectedIds([]); }}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Select value={filterAccountId} onValueChange={(value) => { setFilterAccountId(value); setDisplayLimit(50); setSelectedIds([]); }}>
              <SelectTrigger className="w-[155px] glass-card border-none bg-card/40">
                <Landmark className="w-4 h-4 mr-2 text-muted-foreground" />
                <SelectValue placeholder="All Accounts" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Accounts</SelectItem>
                {accounts.map((account) => (
                  <SelectItem key={account.id} value={String(account.id)}>{account.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={filterType} onValueChange={(value) => { setFilterType(value); setDisplayLimit(50); setSelectedIds([]); }}>
              <SelectTrigger className="w-[130px] glass-card border-none bg-card/40">
                <Filter className="w-4 h-4 mr-2 text-muted-foreground" />
                <SelectValue placeholder="Filter type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="expense">Expenses</SelectItem>
                <SelectItem value="income">Income</SelectItem>
                <SelectItem value="transfer">Transfers</SelectItem>
              </SelectContent>
            </Select>
            <Select value={filterCategory} onValueChange={(value) => { setFilterCategory(value); setDisplayLimit(50); setSelectedIds([]); }}>
              <SelectTrigger className="w-[155px] glass-card border-none bg-card/40">
                <Tag className="w-4 h-4 mr-2 text-muted-foreground" />
                <SelectValue placeholder="All Categories" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {categories.map((c) => (
                  <SelectItem key={c.id} value={c.name}>{c.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={`${sortBy}:${sortOrder}`}
              onValueChange={(value) => {
                const [by, order] = value.split(':') as ['date' | 'amount' | 'category', 'asc' | 'desc'];
                setSortBy(by);
                setSortOrder(order);
              }}
            >
              <SelectTrigger className="w-[155px] glass-card border-none bg-card/40">
                <ArrowUpDown className="w-4 h-4 mr-2 text-muted-foreground" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="date:desc">Newest first</SelectItem>
                <SelectItem value="date:asc">Oldest first</SelectItem>
                <SelectItem value="amount:desc">Highest amount</SelectItem>
                <SelectItem value="amount:asc">Lowest amount</SelectItem>
                <SelectItem value="category:asc">Category A–Z</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-muted-foreground">Date range:</span>
          <Input type="date" aria-label="From date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setDisplayLimit(50); }} className="h-8 w-36 bg-card/40" />
          <span className="text-muted-foreground">to</span>
          <Input type="date" aria-label="To date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); setDisplayLimit(50); }} className="h-8 w-36 bg-card/40" />
          {hasActiveFilters && (
            <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={clearFilters}>
              <X className="mr-1 h-3.5 w-3.5" /> Clear filters
            </Button>
          )}
          {rows.length > 0 && singleCurrency && (
            <div className="ml-auto flex flex-wrap gap-3 text-xs text-muted-foreground">
              <span>Showing {rows.length} of {transactions?.total ?? rows.length}</span>
              <span className="text-emerald-400 font-mono">+{formatCurrency(loadedSummary.income, singleCurrency)}</span>
              <span className="text-rose-400 font-mono">-{formatCurrency(loadedSummary.expense, singleCurrency)}</span>
            </div>
          )}
        </div>
      </div>

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-card/50 p-3">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setSelectedIds(
                  allVisibleSelected
                    ? selectedIds.filter((id) => !visibleIds.includes(id))
                    : [...new Set([...selectedIds, ...visibleIds])].slice(0, 100),
                )
              }
            >
              {allVisibleSelected ? 'Deselect visible' : 'Select visible'}
            </Button>
            <span className="text-xs text-muted-foreground">
              {selectedIds.length ? `${selectedIds.length} selected · 100 max` : 'Select entries to edit or delete together · 100 max'}
            </span>
          </div>
          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Select value={bulkType} onValueChange={setBulkType}>
                <SelectTrigger className="h-9 w-32"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__keep__">Keep type</SelectItem>
                  <SelectItem value="expense">Expense</SelectItem>
                  <SelectItem value="income">Income</SelectItem>
                </SelectContent>
              </Select>
              <Select value={bulkCategory} onValueChange={setBulkCategory}>
                <SelectTrigger className="h-9 w-40"><SelectValue placeholder="Category" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__keep__">Keep category</SelectItem>
                  <SelectItem value="__uncategorized__">Uncategorized</SelectItem>
                  {categories
                    .filter((category) => bulkType === '__keep__' || category.type === bulkType || category.type === 'both')
                    .map((category) => (
                      <SelectItem key={category.id} value={category.name}>{category.name}</SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <Select value={bulkStatus} onValueChange={setBulkStatus}>
                <SelectTrigger className="h-9 w-36"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__keep__">Keep status</SelectItem>
                  <SelectItem value="cleared">Cleared</SelectItem>
                  <SelectItem value="reconciled">Reconciled</SelectItem>
                  <SelectItem value="pending">Pending</SelectItem>
                </SelectContent>
              </Select>
              <Button
                size="sm"
                onClick={() => void applyBulkEdit()}
                disabled={bulkSaving || (bulkCategory === '__keep__' && bulkType === '__keep__' && bulkStatus === '__keep__')}
              >
                {bulkSaving ? 'Saving…' : 'Apply'}
              </Button>
              <Button size="sm" variant="destructive" onClick={() => void applyBulkDelete()} disabled={bulkSaving}>
                Delete ({selectedIds.length})
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="glass-card rounded-2xl overflow-hidden">
        {isLoading ? (
          <div className="p-12 flex justify-center text-muted-foreground">
            <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
          </div>
        ) : rows.length > 0 ? (
          <>
            <div className="divide-y divide-border/50">
              {rows.map((tx) => {
                const account = tx.accountId ? accountMap.get(tx.accountId) : undefined;
                const currency = account?.currency ?? 'INR';
                const signPrefix =
                  tx.type === 'income' || (tx.type === 'transfer' && tx.direction === 'credit')
                    ? '+'
                    : tx.type === 'expense' || (tx.type === 'transfer' && tx.direction === 'debit')
                      ? '-'
                      : '';
                return (
                  <div key={tx.id} className="p-4 flex items-center justify-between hover:bg-white/5 transition-colors group">
                    <div className="flex min-w-0 items-center gap-3">
                      <Checkbox
                        aria-label={`Select transaction ${tx.description || tx.category || tx.id}`}
                        disabled={tx.type === 'transfer' || (!selectedIds.includes(tx.id) && selectedIds.length >= 100)}
                        checked={selectedIds.includes(tx.id)}
                        onCheckedChange={(checked) =>
                          setSelectedIds((current) =>
                            checked ? [...new Set([...current, tx.id])].slice(0, 100) : current.filter((id) => id !== tx.id),
                          )
                        }
                      />
                      <div
                        className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
                          tx.type === 'income'
                            ? 'bg-emerald-500/10 text-emerald-500'
                            : tx.type === 'expense'
                              ? 'bg-rose-500/10 text-rose-500'
                              : 'bg-blue-500/10 text-blue-500'
                        }`}
                      >
                        {tx.type === 'income' ? (
                          <ArrowUpRight className="w-6 h-6" />
                        ) : tx.type === 'expense' ? (
                          <ArrowDownRight className="w-6 h-6" />
                        ) : (
                          <Wallet className="w-6 h-6" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="font-medium text-foreground text-lg leading-tight truncate">
                          {tx.description || tx.merchant || tx.category || 'Transaction'}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 mt-1 text-sm text-muted-foreground">
                          <span className="flex items-center gap-1"><CalendarIcon className="w-3 h-3" /> {formatDate(tx.date)}</span>
                          {account && (
                            <>
                              <span>•</span>
                              <span className="text-xs">{account.name}</span>
                            </>
                          )}
                          <span>•</span>
                          <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground text-xs font-medium">
                            {tx.type === 'transfer' ? (tx.direction === 'credit' ? 'Transfer in' : 'Transfer out') : tx.category || 'Uncategorized'}
                          </span>
                          {tx.status && tx.status !== 'cleared' && (
                            <span className="px-2 py-0.5 rounded-full bg-muted text-[10px] uppercase tracking-wider">{tx.status}</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className={`font-mono font-bold text-lg text-right ${signPrefix === '+' ? 'text-emerald-400' : 'text-foreground'}`}>
                        {signPrefix}{formatCurrency(tx.amount, currency)}
                      </div>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity">
                            <MoreHorizontal className="w-4 h-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-40">
                          <DropdownMenuItem onClick={() => openEdit(tx)}>
                            <Edit className="w-4 h-4 mr-2" /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem className="text-destructive focus:bg-destructive/10 focus:text-destructive" onClick={() => handleDelete(tx)}>
                            <Trash2 className="w-4 h-4 mr-2" /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </div>
                );
              })}
            </div>
            {transactions && transactions.total > rows.length && (
              <div className="border-t p-4 text-center">
                <p className="mb-2 text-xs text-muted-foreground">Showing {rows.length} of {transactions.total} transactions</p>
                <Button variant="outline" onClick={() => setDisplayLimit((value) => Math.min(value + 50, transactions.total))}>Load more</Button>
              </div>
            )}
          </>
        ) : (
          <div className="p-16 text-center flex flex-col items-center">
            <div className="w-16 h-16 rounded-full bg-muted/50 flex items-center justify-center mb-4">
              <Wallet className="w-8 h-8 text-muted-foreground" />
            </div>
            <h3 className="text-xl font-display font-medium text-foreground">No transactions found</h3>
            <p className="text-muted-foreground mt-2 mb-6 max-w-sm">
              You haven&apos;t recorded any transactions matching your filters.
            </p>
            <Button onClick={openCreate}>Add Transaction</Button>
          </div>
        )}
      </div>

      <Dialog open={isFormOpen} onOpenChange={(open) => { if (!open) closeForm(); else setIsFormOpen(true); }}>
        <DialogContent className="sm:max-w-[540px] p-0 overflow-hidden border-border/50 bg-card/95 backdrop-blur-xl">
          <TransactionForm
            tx={editingTx}
            accounts={accounts}
            defaultDate={prefillDate || undefined}
            onClose={closeForm}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TransactionForm({
  tx,
  accounts,
  defaultDate,
  onClose,
}: {
  tx: TxRow | null;
  accounts: AccountSummary[];
  defaultDate?: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const createTx = useCreateTransaction();
  const updateTx = useUpdateTransaction();
  const createCat = useCreateCategory();

  const createTransfer = useMutation({
    mutationFn: (payload: { fromAccountId: number; toAccountId: number; amount: number; date: string; description: string }) =>
      customFetch('/api/transfers', { method: 'POST', responseType: 'json', body: JSON.stringify(payload) }),
  });

  const { data: categoriesData } = useListCategories();
  const categories = categoriesData || [];

  const isEditingTransfer = tx?.type === 'transfer';

  const [formData, setFormData] = useState({
    type: tx?.type || 'expense',
    amount: tx?.amount?.toString() || '',
    date: tx?.date || defaultDate || new Date().toLocaleDateString('en-CA'),
    accountId: String(tx?.accountId || accounts[0]?.id || ''),
    toAccountId: '',
    category: tx?.category || '',
    description: tx?.description || '',
    merchant: tx?.merchant || '',
    paymentMethod: tx?.paymentMethod || '',
    tags: tx?.tags || '',
    needOrWant: tx?.needOrWant || 'need',
    taxDeductible: Boolean(tx?.taxDeductible),
    notes: tx?.notes || '',
    recurring: Boolean(tx?.recurring),
    recurringFrequency: tx?.recurringFrequency || 'monthly',
  });

  useEffect(() => {
    if (!formData.accountId && accounts.length > 0) {
      setFormData((p) => ({ ...p, accountId: String(accounts[0].id) }));
    }
  }, [accounts, formData.accountId]);

  const [categorySearch, setCategorySearch] = useState('');
  const [isCatOpen, setIsCatOpen] = useState(false);

  const selectedAccount = accounts.find((a) => String(a.id) === formData.accountId);
  const symbol = currencyGlyph(selectedAccount?.currency ?? 'INR');

  const filteredCategories = categories.filter(
    (c) =>
      c.name.toLowerCase().includes(categorySearch.toLowerCase()) &&
      (c.type === formData.type || c.type === 'both'),
  );

  const handleCategorySelect = (name: string) => {
    setFormData((p) => ({ ...p, category: name }));
    setIsCatOpen(false);
  };

  const handleCategoryCreate = async (name: string) => {
    try {
      await createCat.mutateAsync({ data: { name, type: formData.type as any } });
      queryClient.invalidateQueries();
      setFormData((p) => ({ ...p, category: name }));
      setIsCatOpen(false);
    } catch (e) {
      toast({ title: 'Error creating category', description: getApiErrorMessage(e, 'Try again.'), variant: 'destructive' });
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = parseFloat(formData.amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || !formData.date) {
      toast({ title: 'Invalid amount or date', description: 'Enter an amount greater than zero.', variant: 'destructive' });
      return;
    }

    if (!tx && formData.type === 'transfer') {
      if (!formData.accountId || !formData.toAccountId || formData.accountId === formData.toAccountId) {
        toast({ title: 'Choose two different accounts', description: 'Select both source and destination accounts for a transfer.', variant: 'destructive' });
        return;
      }
      createTransfer.mutate(
        {
          fromAccountId: Number(formData.accountId),
          toAccountId: Number(formData.toAccountId),
          amount: numericAmount,
          date: formData.date,
          description: formData.description.trim() || 'Transfer',
        },
        {
          onSuccess: () => {
            toast({ title: 'Transfer posted', description: 'Both account entries were recorded atomically.' });
            queryClient.invalidateQueries();
            onClose();
          },
          onError: (err) => {
            toast({ title: 'Transfer failed', description: getApiErrorMessage(err, 'Could not post transfer.'), variant: 'destructive' });
          },
        },
      );
      return;
    }

    const payload: Record<string, unknown> = {
      type: formData.type,
      amount: numericAmount,
      date: formData.date,
      description: formData.description,
      notes: formData.notes,
      ...(isEditingTransfer
        ? {}
        : {
            accountId: formData.accountId ? Number(formData.accountId) : undefined,
            category: formData.category,
            merchant: formData.merchant,
            paymentMethod: formData.paymentMethod,
            tags: formData.tags,
            taxDeductible: formData.taxDeductible,
            recurring: formData.recurring,
            recurringFrequency: formData.recurring ? formData.recurringFrequency : undefined,
            needOrWant: formData.type === 'expense' ? formData.needOrWant : undefined,
          }),
    };

    if (tx) {
      updateTx.mutate(
        { id: tx.id, data: payload as any },
        {
          onSuccess: () => {
            toast({ title: isEditingTransfer ? 'Transfer updated' : 'Transaction updated' });
            queryClient.invalidateQueries();
            onClose();
          },
          onError: (err) => {
            toast({ title: 'Update failed', description: getApiErrorMessage(err, 'Could not update transaction.'), variant: 'destructive' });
          },
        },
      );
    } else {
      createTx.mutate(
        { data: payload as any },
        {
          onSuccess: async (created: any) => {
            if (formData.recurring && created?.id) {
              try {
                await customFetch('/api/recurring', {
                  method: 'POST',
                  responseType: 'json',
                  body: JSON.stringify({
                    entityType: 'transaction',
                    entityId: created.id,
                    frequency: formData.recurringFrequency,
                    nextRunAt: `${formData.date}T12:00:00Z`,
                    mode: 'automatic',
                  }),
                });
              } catch {
                // Transaction itself is already saved
              }
            }
            toast({ title: 'Transaction added' });
            queryClient.invalidateQueries();
            onClose();
          },
          onError: (err) => {
            toast({ title: 'Could not add transaction', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' });
          },
        },
      );
    }
  };

  const saving = createTx.isPending || updateTx.isPending || createTransfer.isPending;

  return (
    <form onSubmit={handleSubmit} className="flex flex-col h-full max-h-[85vh]">
      <DialogHeader className="px-6 py-4 border-b border-border/50">
        <DialogTitle className="text-xl font-display">
          {tx ? (isEditingTransfer ? 'Edit Transfer' : 'Edit Transaction') : 'New Transaction'}
        </DialogTitle>
      </DialogHeader>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
        {isEditingTransfer ? (
          <div className="rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs text-blue-300">
            Linked two-account transfer ({tx.direction === 'credit' ? 'Destination credit' : 'Source debit'}). Changes to amount, date, or description sync to both legs.
          </div>
        ) : (
          <div className="flex bg-muted/50 p-1 rounded-lg">
            {(['expense', 'income', ...(tx ? [] : ['transfer'])] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setFormData((p) => ({ ...p, type: t as any }))}
                className={`flex-1 py-2 text-sm font-medium rounded-md transition-all ${
                  formData.type === t
                    ? t === 'expense'
                      ? 'bg-rose-500 text-white shadow-sm'
                      : t === 'income'
                        ? 'bg-emerald-500 text-white shadow-sm'
                        : 'bg-blue-500 text-white shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t.charAt(0).toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
        )}

        <div className="space-y-4">
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground uppercase tracking-wider">Amount</Label>
            <div className="relative">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-xl text-muted-foreground font-display font-medium">{symbol}</span>
              <Input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={formData.amount}
                onChange={(e) => setFormData((p) => ({ ...p, amount: e.target.value }))}
                className="pl-10 h-14 text-2xl font-display font-bold bg-background/50 border-primary/20 focus-visible:ring-primary/30"
                placeholder="0.00"
                autoFocus
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">
                {formData.type === 'transfer' ? 'From Account' : 'Account'}
              </Label>
              <Select
                disabled={isEditingTransfer}
                value={formData.accountId}
                onValueChange={(value) =>
                  setFormData((p) => ({
                    ...p,
                    accountId: value,
                    toAccountId: p.toAccountId === value ? '' : p.toAccountId,
                  }))
                }
              >
                <SelectTrigger className="bg-background/50"><SelectValue placeholder="Primary account" /></SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={String(account.id)}>{account.name} ({account.currency})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {!tx && formData.type === 'transfer' ? (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground uppercase tracking-wider">To Account</Label>
                <Select value={formData.toAccountId} onValueChange={(value) => setFormData((p) => ({ ...p, toAccountId: value }))}>
                  <SelectTrigger className="bg-background/50"><SelectValue placeholder="Destination account" /></SelectTrigger>
                  <SelectContent>
                    {accounts
                      .filter(
                        (account) =>
                          String(account.id) !== formData.accountId &&
                          (!selectedAccount || account.currency === selectedAccount.currency),
                      )
                      .map((account) => (
                        <SelectItem key={account.id} value={String(account.id)}>{account.name} ({account.currency})</SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>
            ) : !isEditingTransfer ? (
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground uppercase tracking-wider">Category</Label>
                <Popover open={isCatOpen} onOpenChange={setIsCatOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" role="combobox" className="w-full justify-start font-normal bg-background/50 text-left border-border">
                      <Tag className="w-4 h-4 mr-2 text-muted-foreground" />
                      {formData.category || <span className="text-muted-foreground">Select...</span>}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-full p-0" align="start">
                    <div className="p-2 border-b border-border">
                      <Input
                        placeholder="Type a category..."
                        value={categorySearch}
                        onChange={(e) => setCategorySearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && categorySearch && filteredCategories.length === 0) {
                            e.preventDefault();
                            handleCategoryCreate(categorySearch);
                          }
                        }}
                        className="h-8 text-sm"
                      />
                    </div>
                    <div className="max-h-48 overflow-y-auto p-1">
                      {filteredCategories.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => handleCategorySelect(c.name)}
                          className="w-full text-left px-2 py-1.5 text-sm rounded-sm hover:bg-secondary transition-colors"
                        >
                          {c.name}
                        </button>
                      ))}
                      {categorySearch && filteredCategories.length === 0 && (
                        <button
                          type="button"
                          onClick={() => handleCategoryCreate(categorySearch)}
                          className="w-full text-left px-2 py-1.5 text-sm rounded-sm hover:bg-primary/10 text-primary flex items-center transition-colors"
                        >
                          <Plus className="w-3 h-3 mr-2" /> Create &quot;{categorySearch}&quot;
                        </button>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            ) : null}

            <div className="space-y-2 sm:col-span-2">
              <Label className="text-xs text-muted-foreground uppercase tracking-wider">Date</Label>
              <DatePicker value={formData.date} onChange={(val) => setFormData((p) => ({ ...p, date: val }))} />
            </div>
          </div>

          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground uppercase tracking-wider">Description</Label>
            <Input
              placeholder="What was this for?"
              value={formData.description}
              onChange={(e) => setFormData((p) => ({ ...p, description: e.target.value }))}
              className="bg-background/50"
            />
          </div>

          {!isEditingTransfer && formData.type !== 'transfer' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Merchant</Label>
                <Input placeholder="e.g. Swiggy" value={formData.merchant} onChange={(e) => setFormData((p) => ({ ...p, merchant: e.target.value }))} className="bg-background/50 h-9" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Payment method</Label>
                <Input placeholder="UPI, Card, NEFT..." value={formData.paymentMethod} onChange={(e) => setFormData((p) => ({ ...p, paymentMethod: e.target.value }))} className="bg-background/50 h-9" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">Tags</Label>
                <Input placeholder="travel, work" value={formData.tags} onChange={(e) => setFormData((p) => ({ ...p, tags: e.target.value }))} className="bg-background/50 h-9" />
              </div>
            </div>
          )}

          {formData.type === 'expense' && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border/50 p-3">
              <div className="flex gap-4">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="needOrWant"
                    value="need"
                    checked={formData.needOrWant === 'need'}
                    onChange={() => setFormData((p) => ({ ...p, needOrWant: 'need' }))}
                    className="accent-primary"
                  />
                  <span className="text-sm">Need</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="needOrWant"
                    value="want"
                    checked={formData.needOrWant === 'want'}
                    onChange={() => setFormData((p) => ({ ...p, needOrWant: 'want' }))}
                    className="accent-primary"
                  />
                  <span className="text-sm">Want</span>
                </label>
              </div>
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Switch checked={formData.taxDeductible} onCheckedChange={(taxDeductible) => setFormData((p) => ({ ...p, taxDeductible }))} />
                <span>Tax deductible</span>
              </label>
            </div>
          )}

          {!tx && formData.type !== 'transfer' && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/50 p-3">
              <label className="flex items-center gap-2 text-sm cursor-pointer">
                <Switch checked={formData.recurring} onCheckedChange={(recurring) => setFormData((p) => ({ ...p, recurring }))} />
                <span>Repeat automatically</span>
              </label>
              {formData.recurring && (
                <Select value={formData.recurringFrequency} onValueChange={(recurringFrequency) => setFormData((p) => ({ ...p, recurringFrequency }))}>
                  <SelectTrigger className="h-8 w-32"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="daily">Daily</SelectItem>
                    <SelectItem value="weekly">Weekly</SelectItem>
                    <SelectItem value="monthly">Monthly</SelectItem>
                    <SelectItem value="quarterly">Quarterly</SelectItem>
                    <SelectItem value="yearly">Yearly</SelectItem>
                  </SelectContent>
                </Select>
              )}
            </div>
          )}

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Notes</Label>
            <Textarea
              rows={2}
              placeholder="Optional memo or reference..."
              value={formData.notes}
              onChange={(e) => setFormData((p) => ({ ...p, notes: e.target.value }))}
              className="bg-background/50"
            />
          </div>
        </div>
      </div>

      <div className="px-6 py-4 border-t border-border/50 bg-muted/20 flex justify-end gap-3">
        <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
        <Button
          type="submit"
          disabled={
            saving ||
            !formData.amount ||
            Number(formData.amount) <= 0 ||
            !formData.date ||
            (!tx && formData.type === 'transfer' && (!formData.accountId || !formData.toAccountId))
          }
        >
          {tx ? 'Save Changes' : formData.type === 'transfer' ? 'Post Transfer' : 'Record Transaction'}
        </Button>
      </div>
    </form>
  );
}
