import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightLeft, Building2, Check, CheckCircle2, Copy, CreditCard, Landmark,
  LineChart as LineChartIcon, Pencil, Plus, RefreshCw, Scale, Trash2, WalletCards, Webhook,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { formatCurrency } from '@/lib/utils';

type Account = {
  id: number; name: string; type: string; currency: string; openingBalance: number;
  currentBalance: number; institution?: string | null; accountNumberLast4?: string | null;
  interestRate?: number | null; minimumPayment?: number | null; includeInNetWorth?: boolean;
  status: string; lastReconciledDate?: string | null; version: number;
};
type SyncToken = {
  id: number;
  accountId: number;
  accountName: string;
  label: string;
  tokenPrefix: string;
  lastSyncedAt?: string | null;
  syncCount?: number;
};

type AccountFormState = {
  name: string;
  type: string;
  currency: string;
  openingBalance: string;
  institution: string;
  accountNumberLast4: string;
  interestRate: string;
  minimumPayment: string;
  includeInNetWorth: boolean;
};

const emptyForm: AccountFormState = {
  name: '',
  type: 'bank',
  currency: 'INR',
  openingBalance: '0',
  institution: '',
  accountNumberLast4: '',
  interestRate: '',
  minimumPayment: '',
  includeInNetWorth: true,
};

const types = [
  ['bank', 'Bank account'], ['cash', 'Cash'], ['credit_card', 'Credit card'],
  ['loan', 'Loan'], ['investment', 'Investment'], ['wallet', 'Digital wallet'],
];
const currencies = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'CAD', 'AUD'];

export default function Accounts() {
  const client = useQueryClient();
  const { toast } = useToast();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [reconcileAccount, setReconcileAccount] = useState<Account | null>(null);
  const [reconcileForm, setReconcileForm] = useState({ statementDate: new Date().toLocaleDateString('en-CA'), statementBalance: '' });
  const [historyAccount, setHistoryAccount] = useState<Account | null>(null);

  const [syncAccountId, setSyncAccountId] = useState('');
  const [syncLabel, setSyncLabel] = useState('Union Bank Live Alerts');
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [sampleAlert, setSampleAlert] = useState('');
  const [copied, setCopied] = useState(false);
  const [form, setForm] = useState<AccountFormState>(emptyForm);
  const [transfer, setTransfer] = useState({ fromAccountId: '', toAccountId: '', amount: '', date: new Date().toLocaleDateString('en-CA'), description: '' });

  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => customFetch<Account[]>('/api/accounts', { responseType: 'json' }), staleTime: 30_000 });
  const syncTokens = useQuery({ queryKey: ['bank-sync-tokens'], queryFn: () => customFetch<SyncToken[]>('/api/bank-sync/tokens', { responseType: 'json' }), enabled: syncOpen });
  const balanceHistory = useQuery({
    queryKey: ['account-balance-history', historyAccount?.id],
    queryFn: () => customFetch<Array<{ date: string; balance: number }>>(`/api/accounts/${historyAccount!.id}/balance-history`, { responseType: 'json' }),
    enabled: historyAccount !== null,
  });

  const refresh = () => {
    client.invalidateQueries({ queryKey: ['accounts'] });
    client.invalidateQueries({ queryKey: ['/api/dashboard/summary'] });
  };
  const create = useMutation({
    mutationFn: () =>
      customFetch('/api/accounts', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({
          ...form,
          openingBalance: Number(form.openingBalance),
          interestRate: form.interestRate === '' ? null : Number(form.interestRate),
          minimumPayment: form.minimumPayment === '' ? null : Number(form.minimumPayment),
        }),
      }),
    onSuccess: () => { refresh(); setCreateOpen(false); setForm(emptyForm); toast({ title: 'Account created' }); },
    onError: (error: Error) => toast({ title: 'Account could not be created', description: error.message, variant: 'destructive' }),
  });
  const update = useMutation({
    mutationFn: () =>
      customFetch(`/api/accounts/${editing!.id}`, {
        method: 'PATCH',
        responseType: 'json',
        body: JSON.stringify({
          ...form,
          openingBalance: Number(form.openingBalance),
          interestRate: form.interestRate === '' ? null : Number(form.interestRate),
          minimumPayment: form.minimumPayment === '' ? null : Number(form.minimumPayment),
          version: editing!.version,
        }),
      }),
    onSuccess: () => { refresh(); closeEdit(); toast({ title: 'Account updated' }); },
    onError: (error: Error) => toast({ title: 'Account could not be updated', description: error.message, variant: 'destructive' }),
  });
  const remove = useMutation({
    mutationFn: (account: Account) => customFetch(`/api/accounts/${account.id}`, { method: 'DELETE' }),
    onSuccess: () => { refresh(); toast({ title: 'Account removed', description: 'Accounts with transaction history are safely archived.' }); },
    onError: (error: Error) => toast({ title: 'Account could not be removed', description: error.message, variant: 'destructive' }),
  });
  const reconcile = useMutation({
    mutationFn: () =>
      customFetch<{ difference: number; status: string }>(`/api/accounts/${reconcileAccount!.id}/reconcile`, {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({
          statementDate: reconcileForm.statementDate,
          statementBalance: Number(reconcileForm.statementBalance),
        }),
      }),
    onSuccess: (res) => {
      refresh();
      client.invalidateQueries();
      const diff = Number(res.difference ?? 0);
      toast({
        title: diff === 0 ? 'Account reconciled cleanly' : 'Reconciliation recorded with difference',
        description: diff === 0 ? 'Cleared entries up to that date are marked reconciled.' : `Difference of ${formatCurrency(diff, reconcileAccount?.currency ?? 'INR')} vs statement.`,
      });
      setReconcileAccount(null);
    },
    onError: (error: Error) => toast({ title: 'Reconciliation failed', description: error.message, variant: 'destructive' }),
  });
  const beginEdit = (account: Account) => {
    setForm({
      name: account.name,
      type: account.type,
      currency: account.currency || 'INR',
      openingBalance: String(account.openingBalance),
      institution: account.institution ?? '',
      accountNumberLast4: account.accountNumberLast4 ?? '',
      interestRate: account.interestRate != null ? String(account.interestRate) : '',
      minimumPayment: account.minimumPayment != null ? String(account.minimumPayment) : '',
      includeInNetWorth: account.includeInNetWorth !== false,
    });
    setEditing(account);
  };
  const closeEdit = () => { setEditing(null); setForm(emptyForm); };
  const move = useMutation({
    mutationFn: () => customFetch('/api/transfers', { method: 'POST', responseType: 'json', body: JSON.stringify({ ...transfer, fromAccountId: Number(transfer.fromAccountId), toAccountId: Number(transfer.toAccountId), amount: Number(transfer.amount) }) }),
    onSuccess: () => { refresh(); client.invalidateQueries(); setTransferOpen(false); toast({ title: 'Transfer posted', description: 'Both ledger entries were saved atomically.' }); },
    onError: (error: Error) => toast({ title: 'Transfer failed', description: error.message, variant: 'destructive' }),
  });
  const createSyncToken = useMutation({
    mutationFn: () => customFetch<{ token: string }>('/api/bank-sync/tokens', { method: 'POST', responseType: 'json', body: JSON.stringify({ accountId: Number(syncAccountId), label: syncLabel }) }),
    onSuccess: (res) => {
      setCreatedSecret(res.token);
      client.invalidateQueries({ queryKey: ['bank-sync-tokens'] });
      toast({ title: 'Live alert webhook created', description: 'Copy your secret token now—it will not be shown again.' });
    },
    onError: (error: Error) => toast({ title: 'Could not create sync token', description: error.message, variant: 'destructive' }),
  });
  const revokeSyncToken = useMutation({
    mutationFn: (id: number) => customFetch(`/api/bank-sync/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => { client.invalidateQueries({ queryKey: ['bank-sync-tokens'] }); toast({ title: 'Sync connection revoked' }); },
    onError: (error: Error) => toast({ title: 'Could not revoke token', description: error.message, variant: 'destructive' }),
  });
  const testAlertIngest = useMutation({
    mutationFn: () =>
      customFetch<{ status: string }>('/api/bank-sync/webhook', {
        method: 'POST',
        responseType: 'json',
        headers: { 'X-Webhook-Secret': createdSecret! },
        body: JSON.stringify({ text: sampleAlert }),
      }),
    onSuccess: (res) => {
      client.invalidateQueries();
      setSampleAlert('');
      toast({
        title: res.status === 'duplicate' ? 'Already recorded (duplicate)' : 'Live transaction recorded',
        description: res.status === 'duplicate' ? 'Duplicate alert skipped safely.' : 'Parsed and added to your linked account.',
      });
    },
    onError: (error: Error) => toast({ title: 'Could not parse alert', description: error.message, variant: 'destructive' }),
  });

  const rows = accounts.data ?? [];
  const currencyBalances = rows.reduce<Record<string, number>>((totals, account) => {
    totals[account.currency] = (totals[account.currency] ?? 0) + account.currentBalance;
    return totals;
  }, {});
  const webhookUrl = `${window.location.origin}/api/bank-sync/webhook`;

  return (
    <div className="space-y-7 pb-10">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">Money map</p>
          <h1 className="mt-1 text-3xl font-bold">Accounts</h1>
          <p className="mt-1 text-sm text-muted-foreground">Opening balances plus cleared and reconciled ledger entries.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="icon" onClick={refresh} aria-label="Refresh balances"><RefreshCw className="h-4 w-4" /></Button>
          <Dialog open={syncOpen} onOpenChange={setSyncOpen}>
            <DialogTrigger asChild><Button variant="outline"><Webhook className="mr-2 h-4 w-4" />Live Bank Alerts</Button></DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
              <DialogHeader>
                <DialogTitle>Live bank alert sync (Union Bank &amp; UPI)</DialogTitle>
                <DialogDescription>
                  Indian banks including Union Bank of India only allow direct core API pulls through an RBI-licensed Account Aggregator (FIU). For personal live sync, forward your bank SMS or email debit/credit alerts to this secure webhook.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Target account">
                    <AccountSelect value={syncAccountId} onChange={setSyncAccountId} rows={rows} />
                  </Field>
                  <Field label="Connection label">
                    <Input value={syncLabel} onChange={(e) => setSyncLabel(e.target.value)} placeholder="Union Bank Savings" />
                  </Field>
                </div>
                <Button disabled={!syncAccountId || createSyncToken.isPending} onClick={() => createSyncToken.mutate()}>
                  Generate webhook secret
                </Button>
                {createdSecret && (
                  <div className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-4 text-xs">
                    <p className="font-semibold">Webhook endpoint</p>
                    <code className="block break-all rounded bg-background/80 p-2">{webhookUrl}</code>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">Header: <code>X-Webhook-Secret</code></span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          void navigator.clipboard.writeText(createdSecret);
                          setCopied(true);
                          setTimeout(() => setCopied(false), 1500);
                        }}
                      >
                        {copied ? <Check className="mr-1 h-3.5 w-3.5" /> : <Copy className="mr-1 h-3.5 w-3.5" />}
                        {copied ? 'Copied' : 'Copy secret'}
                      </Button>
                    </div>
                    <code className="block break-all rounded bg-background/80 p-2">{createdSecret}</code>
                    <div className="space-y-2 border-t pt-3">
                      <Label className="text-xs">Test with a Union Bank SMS / email alert</Label>
                      <Textarea
                        value={sampleAlert}
                        onChange={(e) => setSampleAlert(e.target.value)}
                        placeholder="e.g. A/c *4321 debited for Rs 450.00 on 02-12-26; UPI/SWIGGY Ref 6337123456"
                      />
                      <Button type="button" size="sm" disabled={!sampleAlert.trim() || testAlertIngest.isPending} onClick={() => testAlertIngest.mutate()}>
                        Test &amp; record alert
                      </Button>
                    </div>
                  </div>
                )}
                {(syncTokens.data ?? []).length > 0 && (
                  <div className="space-y-2 border-t pt-3">
                    <p className="text-xs font-semibold">Active sync connections</p>
                    {syncTokens.data!.map((item) => (
                      <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 p-2.5 text-xs">
                        <div>
                          <p className="font-medium">{item.label} · {item.accountName}</p>
                          <p className="text-muted-foreground">{item.tokenPrefix}… · {item.syncCount ?? 0} synced</p>
                        </div>
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => revokeSyncToken.mutate(item.id)}>Revoke</Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DialogContent>
          </Dialog>
          <Dialog open={transferOpen} onOpenChange={setTransferOpen}><DialogTrigger asChild><Button variant="outline"><ArrowRightLeft className="mr-2 h-4 w-4" />Transfer</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>Move money</DialogTitle></DialogHeader>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="From"><AccountSelect value={transfer.fromAccountId} onChange={value => setTransfer(p => ({ ...p, fromAccountId: value }))} rows={rows} /></Field>
              <Field label="To"><AccountSelect value={transfer.toAccountId} onChange={value => setTransfer(p => ({ ...p, toAccountId: value }))} rows={rows.filter(a => String(a.id) !== transfer.fromAccountId)} /></Field>
              <Field label="Amount"><Input type="number" min="0.01" step="0.01" value={transfer.amount} onChange={e => setTransfer(p => ({ ...p, amount: e.target.value }))} /></Field>
              <Field label="Date"><Input type="date" value={transfer.date} onChange={e => setTransfer(p => ({ ...p, date: e.target.value }))} /></Field>
              <div className="sm:col-span-2"><Field label="Note"><Input value={transfer.description} onChange={e => setTransfer(p => ({ ...p, description: e.target.value }))} /></Field></div>
            </div><Button onClick={() => move.mutate()} disabled={move.isPending || !transfer.fromAccountId || !transfer.toAccountId || !transfer.amount}>Post transfer</Button>
          </DialogContent></Dialog>
          <Dialog open={createOpen} onOpenChange={(open) => { setCreateOpen(open); if (!open) setForm(emptyForm); }}>
            <DialogTrigger asChild><Button><Plus className="mr-2 h-4 w-4" />Add account</Button></DialogTrigger>
            <DialogContent className="max-h-[90vh] overflow-y-auto">
              <DialogHeader><DialogTitle>Add account</DialogTitle></DialogHeader>
              <AccountFields form={form} setForm={setForm} />
              <Button onClick={() => create.mutate()} disabled={create.isPending || form.name.trim().length < 2}>Create account</Button>
            </DialogContent>
          </Dialog>
        </div>
      </header>

      <Dialog open={editing !== null} onOpenChange={open => { if (!open) closeEdit(); }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>Edit account</DialogTitle></DialogHeader>
          <AccountFields form={form} setForm={setForm} />
          <Button onClick={() => update.mutate()} disabled={update.isPending || form.name.trim().length < 2}>Save changes</Button>
        </DialogContent>
      </Dialog>

      <Dialog open={reconcileAccount !== null} onOpenChange={(open) => { if (!open) setReconcileAccount(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reconcile {reconcileAccount?.name}</DialogTitle>
            <DialogDescription>
              Compare your Finance Intelli cleared balance ({formatCurrency(reconcileAccount?.currentBalance ?? 0, reconcileAccount?.currency ?? 'INR')}) against your bank statement.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Field label="Statement closing date">
              <Input type="date" value={reconcileForm.statementDate} onChange={(e) => setReconcileForm((p) => ({ ...p, statementDate: e.target.value }))} />
            </Field>
            <Field label={`Statement balance (${reconcileAccount?.currency ?? 'INR'})`}>
              <Input type="number" step="0.01" value={reconcileForm.statementBalance} onChange={(e) => setReconcileForm((p) => ({ ...p, statementBalance: e.target.value }))} />
            </Field>
            <Button className="w-full" disabled={reconcile.isPending || reconcileForm.statementBalance === '' || !reconcileForm.statementDate} onClick={() => reconcile.mutate()}>
              <CheckCircle2 className="mr-2 h-4 w-4" /> Mark cleared entries reconciled
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={historyAccount !== null} onOpenChange={(open) => { if (!open) setHistoryAccount(null); }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Balance history · {historyAccount?.name}</DialogTitle>
          </DialogHeader>
          <div className="h-64 w-full">
            {balanceHistory.isLoading ? (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Loading balance curve…</div>
            ) : (balanceHistory.data ?? []).length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={balanceHistory.data}>
                  <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} width={70} />
                  <Tooltip formatter={(value: number) => formatCurrency(value, historyAccount?.currency ?? 'INR')} />
                  <Area type="monotone" dataKey="balance" stroke="hsl(var(--primary))" fill="hsl(var(--primary))" fillOpacity={0.18} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">No posted ledger movements yet.</div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      <div className="glass-card flex items-start gap-4 rounded-2xl p-5">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><WalletCards className="h-5 w-5" /></div>
        <div>
          <p className="text-xs text-muted-foreground">Balances by currency</p>
          <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
            {Object.entries(currencyBalances).length
              ? Object.entries(currencyBalances).map(([currency, amount]) => <p key={currency} className="font-mono text-xl font-bold">{formatCurrency(amount, currency)}</p>)
              : <p className="font-mono text-xl font-bold">{formatCurrency(0)}</p>}
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">Separate totals are shown until exchange rates are configured.</p>
        </div>
      </div>

      {accounts.isLoading ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{[1, 2, 3].map((i) => <div key={i} className="h-44 animate-pulse rounded-2xl bg-muted" />)}</div>
      ) : rows.length === 0 ? (
        <div className="glass-card rounded-2xl p-14 text-center">
          <WalletCards className="mx-auto h-10 w-10 text-primary" />
          <h2 className="mt-4 text-xl font-semibold">Add where your money lives</h2>
          <Button className="mt-5" onClick={() => setCreateOpen(true)}>Add first account</Button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((account) => {
            const Icon = account.type === 'bank' ? Landmark : account.type === 'credit_card' ? CreditCard : Building2;
            return (
              <article key={account.id} className="glass-card-hover rounded-2xl p-5">
                <div className="flex justify-between">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><Icon className="h-5 w-5" /></div>
                  <div className="flex items-center gap-1">
                    <Button variant="ghost" size="icon" aria-label={`Balance history for ${account.name}`} title="Balance history" onClick={() => setHistoryAccount(account)}>
                      <LineChartIcon className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Reconcile ${account.name}`}
                      title="Reconcile statement"
                      onClick={() => {
                        setReconcileForm({ statementDate: new Date().toLocaleDateString('en-CA'), statementBalance: String(account.currentBalance) });
                        setReconcileAccount(account);
                      }}
                    >
                      <Scale className="h-4 w-4" />
                    </Button>
                    <Button variant="ghost" size="icon" aria-label={`Edit ${account.name}`} onClick={() => beginEdit(account)}><Pencil className="h-4 w-4" /></Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="text-destructive hover:text-destructive"
                      aria-label={`Delete ${account.name}`}
                      disabled={remove.isPending}
                      onClick={() => {
                        if (confirm(`Remove ${account.name}? Existing transactions will be preserved.`)) remove.mutate(account);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                <p className="mt-5 text-sm text-muted-foreground">
                  {account.institution || account.currency}{account.accountNumberLast4 ? ` · ••••${account.accountNumberLast4}` : ''} · <span className="capitalize">{account.type.replace('_', ' ')}</span>
                </p>
                <h2 className="truncate text-lg font-semibold">{account.name}</h2>
                <p className="mt-3 font-mono text-2xl font-bold">{formatCurrency(account.currentBalance, account.currency)}</p>
                <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
                  <span>Opening {formatCurrency(account.openingBalance, account.currency)}</span>
                  {account.lastReconciledDate && <span>Reconciled {account.lastReconciledDate}</span>}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1.5"><Label>{label}</Label>{children}</div>;
}

function AccountFields({
  form,
  setForm,
}: {
  form: AccountFormState;
  setForm: React.Dispatch<React.SetStateAction<AccountFormState>>;
}) {
  const isDebt = form.type === 'credit_card' || form.type === 'loan';
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))} placeholder="Union Bank Savings" /></Field>
      </div>
      <Field label="Type">
        <Select value={form.type} onValueChange={(value) => setForm((p) => ({ ...p, type: value }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{types.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <Field label="Currency">
        <Select value={form.currency} onValueChange={(value) => setForm((p) => ({ ...p, currency: value }))}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>{currencies.map((code) => <SelectItem key={code} value={code}>{code}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <Field label="Opening balance"><Input type="number" step="0.01" value={form.openingBalance} onChange={(e) => setForm((p) => ({ ...p, openingBalance: e.target.value }))} /></Field>
      <Field label="Last 4 digits (optional)"><Input maxLength={4} value={form.accountNumberLast4} onChange={(e) => setForm((p) => ({ ...p, accountNumberLast4: e.target.value.replace(/\D/g, '') }))} placeholder="4321" /></Field>
      <div className="sm:col-span-2">
        <Field label="Institution"><Input value={form.institution} onChange={(e) => setForm((p) => ({ ...p, institution: e.target.value }))} placeholder="Union Bank of India" /></Field>
      </div>
      {isDebt && (
        <>
          <Field label="Interest rate (% APR)"><Input type="number" min="0" step="0.01" value={form.interestRate} onChange={(e) => setForm((p) => ({ ...p, interestRate: e.target.value }))} placeholder="14.5" /></Field>
          <Field label="Minimum payment"><Input type="number" min="0" step="0.01" value={form.minimumPayment} onChange={(e) => setForm((p) => ({ ...p, minimumPayment: e.target.value }))} placeholder="2500" /></Field>
        </>
      )}
      <div className="sm:col-span-2 flex items-center justify-between rounded-xl border p-3">
        <div>
          <p className="text-sm font-medium">Include in net worth</p>
          <p className="text-xs text-muted-foreground">Exclude escrow or tracking-only accounts if desired.</p>
        </div>
        <Switch checked={form.includeInNetWorth} onCheckedChange={(checked) => setForm((p) => ({ ...p, includeInNetWorth: checked }))} />
      </div>
    </div>
  );
}

function AccountSelect({ value, onChange, rows }: { value: string; onChange: (value: string) => void; rows: Account[] }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger><SelectValue placeholder="Choose account" /></SelectTrigger>
      <SelectContent>{rows.map((a) => <SelectItem key={a.id} value={String(a.id)}>{a.name} · {formatCurrency(a.currentBalance, a.currency)}</SelectItem>)}</SelectContent>
    </Select>
  );
}
