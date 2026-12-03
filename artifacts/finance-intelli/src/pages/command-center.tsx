import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import {
  ArrowRightLeft, ArrowUpRight, CalendarClock, Check, CheckCircle2, ChevronRight,
  CircleDollarSign, FileUp, Heart, Play, Plus, Repeat2, ShieldCheck, Sparkles,
  Trash2, TrendingDown, TrendingUp,
} from 'lucide-react';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { formatCurrency } from '@/lib/utils';

type CommandData = {
  tasks: Array<{ id: string; priority: string; title: string; detail: string; href: string }>;
  balances: Array<{ id: number; name: string; balance: number }>;
  setup?: { hasAccounts: boolean; hasTransactions: boolean; hasBudget: boolean; hasGoal: boolean };
  upcomingBills: Array<{ id: number; title: string; dueDate: string; amount?: string }>;
  activeSubscriptions: number;
  unreadNotifications: number;
  allClear: boolean;
};
type CashFlow = {
  openingBalance: number | null;
  events: Array<{ date: string; title: string; amount: number; projectedBalance: number; warning: boolean }>;
  lowestBalance: number | null;
  hasShortfall: boolean;
  hasMixedCurrencies?: boolean;
  currencyBalances?: Array<{ currency: string; balance: number }>;
};
type Subscriptions = {
  subscriptions: Array<{ id: number; merchant: string; amount: string; frequency: string; nextChargeDate?: string; status: string; cancelUrl?: string }>;
  detected: Array<{ merchant: string; average: string; occurrences: number; lastCharge: string }>;
};
type MonthlyBrief = {
  month: string;
  through: string;
  isPartialMonth: boolean;
  hasMixedCurrencies: boolean;
  summaries: Array<{
    currency: string; income: number; expenses: number; net: number;
    previousIncome: number; previousExpenses: number; previousNet: number;
    savingsRate: number | null; projectedExpenses: number;
    topCategory: { name: string; amount: number } | null;
    highlights: Array<{ title: string; detail: string; tone: 'positive' | 'caution' | 'neutral' }>;
  }>;
};

export default function CommandCenter() {
  const client = useQueryClient();
  const { toast } = useToast();
  const [sandbox, setSandbox] = useState(() => sessionStorage.getItem('finance-sandbox') === 'true');
  const [subOpen, setSubOpen] = useState(false);
  const [subForm, setSubForm] = useState({ merchant: '', amount: '', frequency: 'monthly', nextChargeDate: '' });

  const command = useQuery({ queryKey: ['command-center'], queryFn: () => customFetch<CommandData>('/api/command-center', { responseType: 'json' }) });
  const brief = useQuery({ queryKey: ['monthly-brief'], queryFn: () => customFetch<MonthlyBrief>('/api/monthly-brief', { responseType: 'json' }) });
  const cash = useQuery({ queryKey: ['cash-flow'], queryFn: () => customFetch<CashFlow>('/api/cash-flow?days=30', { responseType: 'json' }) });
  const subs = useQuery({ queryKey: ['subscriptions'], queryFn: () => customFetch<Subscriptions>('/api/subscriptions', { responseType: 'json' }) });
  const recurring = useQuery({ queryKey: ['recurring-rules'], queryFn: () => customFetch<any[]>('/api/recurring', { responseType: 'json' }) });

  const saveSubscription = useMutation({
    mutationFn: (item: { merchant: string; amount: number; frequency?: string; nextChargeDate?: string; source?: string }) =>
      customFetch('/api/subscriptions', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({
          merchant: item.merchant,
          amount: item.amount,
          frequency: item.frequency || 'monthly',
          nextChargeDate: item.nextChargeDate || undefined,
          source: item.source || 'manual',
        }),
      }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['subscriptions'] });
      client.invalidateQueries({ queryKey: ['command-center'] });
      setSubOpen(false);
      setSubForm({ merchant: '', amount: '', frequency: 'monthly', nextChargeDate: '' });
      toast({ title: 'Subscription tracked' });
    },
    onError: (err: Error) => toast({ title: 'Could not save subscription', description: err.message, variant: 'destructive' }),
  });

  const updateSubscriptionStatus = useMutation({
    mutationFn: ({ id, status }: { id: number; status: string }) =>
      customFetch(`/api/subscriptions/${id}`, { method: 'PATCH', responseType: 'json', body: JSON.stringify({ status }) }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['subscriptions'] });
      client.invalidateQueries({ queryKey: ['command-center'] });
    },
    onError: (err: Error) => toast({ title: 'Could not update subscription', description: err.message, variant: 'destructive' }),
  });

  const deleteSubscription = useMutation({
    mutationFn: (id: number) => customFetch(`/api/subscriptions/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['subscriptions'] });
      client.invalidateQueries({ queryKey: ['command-center'] });
      toast({ title: 'Subscription removed' });
    },
    onError: (err: Error) => toast({ title: 'Could not remove subscription', description: err.message, variant: 'destructive' }),
  });

  const completeReminder = useMutation({
    mutationFn: (id: number) => customFetch(`/api/reminders/${id}/complete`, { method: 'POST', responseType: 'json', body: '{}' }),
    onSuccess: () => {
      client.invalidateQueries();
      toast({ title: 'Reminder marked complete' });
    },
    onError: (err: Error) => toast({ title: 'Could not complete reminder', description: err.message, variant: 'destructive' }),
  });

  const processRecurring = useMutation({
    mutationFn: () => customFetch<{ processed: number }>('/api/recurring/process', { method: 'POST', responseType: 'json', body: '{}' }),
    onSuccess: (res) => {
      client.invalidateQueries();
      toast({
        title: res.processed ? `${res.processed} recurring item(s) processed` : 'All recurring schedules are up to date',
      });
    },
    onError: (err: Error) => toast({ title: 'Could not process recurring rules', description: err.message, variant: 'destructive' }),
  });

  const onboarding = [
    { label: 'Add a financial account', done: Boolean(command.data?.setup?.hasAccounts), href: '/accounts' },
    { label: 'Record or import activity', done: Boolean(command.data?.setup?.hasTransactions), href: '/transactions' },
    { label: 'Set a spending budget', done: Boolean(command.data?.setup?.hasBudget), href: '/budgets' },
    { label: 'Create a savings goal', done: Boolean(command.data?.setup?.hasGoal), href: '/goals' },
  ];
  const progress = (onboarding.filter((item) => item.done).length / onboarding.length) * 100;
  const setDemo = (value: boolean) => {
    setSandbox(value);
    sessionStorage.setItem('finance-sandbox', String(value));
  };
  const activeRecurringCount = (recurring.data ?? []).filter((r) => r.status === 'active').length;

  return (
    <div className="space-y-7 pb-12">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[.18em] text-primary">Today</p>
          <h1 className="mt-1 text-3xl font-bold">Financial command centre</h1>
          <p className="mt-1 text-sm text-muted-foreground">The decisions that matter now, ordered by urgency.</p>
        </div>
        <div className="flex items-center gap-3 rounded-xl border bg-card px-4 py-2.5">
          <Play className="h-4 w-4 text-primary" />
          <div>
            <p className="text-sm font-medium">Sandbox mode</p>
            <p className="text-[11px] text-muted-foreground">Try scenarios without changing data</p>
          </div>
          <Switch checked={sandbox} onCheckedChange={setDemo} />
        </div>
      </header>

      <div className="flex flex-wrap gap-2">
        <Button asChild size="sm">
          <Link href="/transactions?new=true"><Plus className="mr-1.5 h-4 w-4" /> Add transaction</Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link href="/accounts"><ArrowRightLeft className="mr-1.5 h-4 w-4" /> Transfer / Sync</Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link href="/plan"><FileUp className="mr-1.5 h-4 w-4" /> Import statement</Link>
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link href="/giving"><Heart className="mr-1.5 h-4 w-4" /> Record giving</Link>
        </Button>
        {activeRecurringCount > 0 && (
          <Button size="sm" variant="outline" disabled={processRecurring.isPending} onClick={() => processRecurring.mutate()}>
            <Repeat2 className="mr-1.5 h-4 w-4" /> Process recurring ({activeRecurringCount})
          </Button>
        )}
      </div>

      {sandbox && (
        <div className="rounded-2xl border border-primary/30 bg-primary/10 p-4 text-sm">
          <strong>Safe simulation is active.</strong> Calculators and previews remain available, while saved financial records are protected.
        </div>
      )}

      <section className="glass-card overflow-hidden rounded-2xl border border-primary/15">
        <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border/50 px-5 py-4 sm:px-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[.14em] text-primary">Your money, made clearer</p>
            <h2 className="mt-1 text-xl font-semibold">Monthly brief</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              A running view for {brief.data?.month ?? 'this month'}{brief.data?.through ? ` · through ${brief.data.through}` : ''}
            </p>
          </div>
          <Link href="/reports" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            Open reports <ArrowUpRight className="h-4 w-4" />
          </Link>
        </div>
        {brief.isLoading ? (
          <div className="grid gap-4 p-5 sm:grid-cols-3">
            <div className="h-20 animate-pulse rounded-xl bg-muted/50" />
            <div className="h-20 animate-pulse rounded-xl bg-muted/50" />
            <div className="h-20 animate-pulse rounded-xl bg-muted/50" />
          </div>
        ) : brief.data?.summaries.length ? (
          <div className="divide-y divide-border/50">
            {brief.data.summaries.map((summary) => (
              <div key={summary.currency} className="grid gap-5 p-5 sm:grid-cols-[1fr_1.1fr] sm:p-6">
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <p className="text-xs font-medium text-muted-foreground">
                      {summary.currency} · {brief.data?.isPartialMonth ? 'month to date' : 'this month'}
                    </p>
                    <span className="rounded-full bg-muted px-2.5 py-1 text-[10px] text-muted-foreground">
                      {summary.savingsRate == null ? 'Add income to see savings rate' : `${summary.savingsRate}% savings rate`}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <BriefMetric label="Income" amount={summary.income} currency={summary.currency} />
                    <BriefMetric label="Spending" amount={summary.expenses} currency={summary.currency} />
                    <BriefMetric label="Net cash flow" amount={summary.net} currency={summary.currency} />
                    <BriefMetric label="Est. month-end spend" amount={summary.projectedExpenses} currency={summary.currency} />
                  </div>
                  <p className="mt-2 text-[10px] text-muted-foreground">Spend estimate extends your current daily pace through month-end.</p>
                  <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                    {summary.expenses <= summary.previousExpenses ? (
                      <TrendingDown className="h-4 w-4 text-emerald-500" />
                    ) : (
                      <TrendingUp className="h-4 w-4 text-amber-500" />
                    )}{' '}
                    Compared with the same dates last month: spending{' '}
                    {summary.previousExpenses
                      ? `${Math.round((Math.abs(summary.expenses - summary.previousExpenses) / summary.previousExpenses) * 100)}% ${summary.expenses <= summary.previousExpenses ? 'lower' : 'higher'}`
                      : 'building a baseline'}
                  </div>
                </div>
                <div className="space-y-2">
                  {summary.highlights.map((highlight, index) => (
                    <div
                      key={`${highlight.title}-${index}`}
                      className={`rounded-xl border p-3 ${
                        highlight.tone === 'caution'
                          ? 'border-amber-500/20 bg-amber-500/5'
                          : highlight.tone === 'positive'
                            ? 'border-emerald-500/20 bg-emerald-500/5'
                            : 'border-border/50 bg-muted/25'
                      }`}
                    >
                      <p className="text-sm font-semibold">{highlight.title}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{highlight.detail}</p>
                    </div>
                  ))}
                  {summary.topCategory && (
                    <Link
                      href="/transactions"
                      className="flex items-center justify-between rounded-xl border border-dashed border-border/60 px-3 py-2 text-xs hover:border-primary/40"
                    >
                      <span className="text-muted-foreground">
                        Biggest category · <strong className="text-foreground">{summary.topCategory.name}</strong>
                      </span>
                      <span className="font-mono">{formatCurrency(summary.topCategory.amount, summary.currency)}</span>
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-6">
            <h3 className="font-semibold">Start with one account</h3>
            <p className="mt-1 max-w-xl text-sm text-muted-foreground">
              Add an account and import or record a few transactions. Your monthly brief will show income, spending, savings, and changes over time.
            </p>
            <Link href="/accounts">
              <Button className="mt-4" size="sm">Add an account <ArrowUpRight className="ml-2 h-4 w-4" /></Button>
            </Link>
          </div>
        )}
        {brief.data?.hasMixedCurrencies && (
          <p className="border-t border-border/50 px-5 py-3 text-xs text-muted-foreground">
            Each currency is shown separately. No exchange rates are assumed.
          </p>
        )}
      </section>

      <div className="grid gap-4 sm:grid-cols-3">
        <Metric icon={CircleDollarSign} label="Accounts tracked" value={String(command.data?.balances.length ?? 0)} />
        <Metric icon={Repeat2} label="Active subscriptions" value={String(command.data?.activeSubscriptions ?? 0)} />
        <Metric
          icon={CalendarClock}
          label="30-day lowest balance"
          value={
            cash.data?.hasMixedCurrencies
              ? 'Multiple currencies'
              : cash.data?.lowestBalance == null
                ? '—'
                : formatCurrency(cash.data.lowestBalance)
          }
          warn={cash.data?.hasShortfall}
        />
      </div>

      <section className="grid gap-5 xl:grid-cols-[1.2fr_.8fr]">
        <div className="glass-card rounded-2xl p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-lg font-semibold">Action queue</h2>
              <p className="text-xs text-muted-foreground">Generated from bills, budgets, and account balances.</p>
            </div>
            <Sparkles className="h-5 w-5 text-primary" />
          </div>
          <div className="mt-4 space-y-2">
            {command.data?.allClear && (
              <Empty icon={CheckCircle2} title="You are all clear" text="No urgent financial actions were detected." />
            )}
            {command.data?.tasks.map((task) => {
              const reminderId = task.id.startsWith('reminder-') ? Number(task.id.replace('reminder-', '')) : null;
              return (
                <div key={task.id} className="flex items-center gap-2 rounded-xl border bg-background/40 p-3 transition hover:border-primary/40">
                  <Link href={task.href} className="flex min-w-0 flex-1 items-center gap-3">
                    <div className={`h-2.5 w-2.5 shrink-0 rounded-full ${task.priority === 'urgent' ? 'bg-red-500' : 'bg-amber-400'}`} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{task.title}</p>
                      <p className="truncate text-xs text-muted-foreground">{task.detail}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </Link>
                  {reminderId && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="shrink-0"
                      disabled={completeReminder.isPending}
                      onClick={() => completeReminder.mutate(reminderId)}
                    >
                      <Check className="mr-1 h-3.5 w-3.5" /> Done
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="glass-card rounded-2xl p-5">
          <h2 className="text-lg font-semibold">Getting started</h2>
          <p className="text-xs text-muted-foreground">A guided foundation for reliable insights.</p>
          <Progress className="mt-4" value={progress} />
          <p className="mt-2 text-xs text-muted-foreground">{Math.round(progress)}% complete</p>
          <div className="mt-4 space-y-2">
            {onboarding.map((item) => (
              <Link href={item.href} key={item.label} className="flex items-center gap-2 rounded-lg p-2 text-sm hover:bg-white/5">
                {item.done ? <CheckCircle2 className="h-4 w-4 text-primary" /> : <div className="h-4 w-4 rounded-full border" />}
                <span className="flex-1">{item.label}</span>
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="grid gap-5 lg:grid-cols-2">
        <div className="glass-card rounded-2xl p-5">
          <h2 className="text-lg font-semibold">Cash-flow runway</h2>
          <p className="text-xs text-muted-foreground">Scheduled bills and projected balances for the next 30 days.</p>
          <div className="mt-4 space-y-2">
            {cash.data?.hasMixedCurrencies ? (
              <Empty icon={ShieldCheck} title="Balances use different currencies" text="Review each account separately. A combined forecast needs exchange rates." />
            ) : cash.data?.events.length ? (
              cash.data.events.slice(0, 8).map((event) => (
                <div key={`${event.date}-${event.title}`} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-3 rounded-xl bg-muted/40 p-3 text-sm">
                  <span className="text-xs text-muted-foreground">{event.date}</span>
                  <span className="truncate">{event.title}</span>
                  <span className={`font-mono ${event.warning ? 'text-red-400' : ''}`}>{formatCurrency(event.projectedBalance)}</span>
                </div>
              ))
            ) : (
              <Empty icon={ShieldCheck} title="No scheduled outflows" text="Add bill reminders to see your future cash position." />
            )}
          </div>
        </div>

        <div className="glass-card rounded-2xl p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-lg font-semibold">Subscription watch</h2>
              <p className="text-xs text-muted-foreground">Saved services and recurring charges detected from ledger patterns.</p>
            </div>
            <Dialog open={subOpen} onOpenChange={setSubOpen}>
              <DialogTrigger asChild>
                <Button size="sm" variant="outline"><Plus className="mr-1 h-3.5 w-3.5" /> Add</Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-md">
                <DialogHeader><DialogTitle>Track a subscription</DialogTitle></DialogHeader>
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!subForm.merchant.trim() || !subForm.amount) return;
                    saveSubscription.mutate({
                      merchant: subForm.merchant.trim(),
                      amount: Number(subForm.amount),
                      frequency: subForm.frequency,
                      nextChargeDate: subForm.nextChargeDate || undefined,
                    });
                  }}
                >
                  <div><Label>Service / Merchant</Label><Input className="mt-1" required value={subForm.merchant} onChange={(e) => setSubForm((p) => ({ ...p, merchant: e.target.value }))} placeholder="e.g. Spotify, Fiber Internet" /></div>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>Amount</Label><Input className="mt-1" type="number" min="1" step="0.01" required value={subForm.amount} onChange={(e) => setSubForm((p) => ({ ...p, amount: e.target.value }))} /></div>
                    <div>
                      <Label>Frequency</Label>
                      <Select value={subForm.frequency} onValueChange={(frequency) => setSubForm((p) => ({ ...p, frequency }))}>
                        <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="weekly">Weekly</SelectItem>
                          <SelectItem value="monthly">Monthly</SelectItem>
                          <SelectItem value="quarterly">Quarterly</SelectItem>
                          <SelectItem value="yearly">Yearly</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <div><Label>Next renewal date (optional)</Label><Input className="mt-1" type="date" value={subForm.nextChargeDate} onChange={(e) => setSubForm((p) => ({ ...p, nextChargeDate: e.target.value }))} /></div>
                  <Button type="submit" className="w-full" disabled={saveSubscription.isPending}>Save subscription</Button>
                </form>
              </DialogContent>
            </Dialog>
          </div>
          <div className="mt-4 space-y-2">
            {subs.data?.subscriptions.slice(0, 6).map((item) => (
              <div key={item.id} className="flex items-center gap-2 rounded-xl bg-muted/40 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{item.merchant}</p>
                  <p className="text-xs capitalize text-muted-foreground">
                    {item.frequency} · {item.status}{item.nextChargeDate ? ` · ${item.nextChargeDate}` : ''}
                  </p>
                </div>
                <span className="font-mono text-sm">{formatCurrency(Number(item.amount))}</span>
                {item.status === 'active' ? (
                  <Button size="sm" variant="ghost" onClick={() => updateSubscriptionStatus.mutate({ id: item.id, status: 'paused' })}>Pause</Button>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => updateSubscriptionStatus.mutate({ id: item.id, status: 'active' })}>Resume</Button>
                )}
                <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" aria-label={`Delete ${item.merchant}`} onClick={() => deleteSubscription.mutate(item.id)}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
            {subs.data?.detected.slice(0, 3).map((item) => (
              <div key={item.merchant} className="flex items-center gap-3 rounded-xl border border-dashed border-primary/30 p-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{item.merchant}</p>
                  <p className="text-xs text-primary">Possible subscription · {item.occurrences} charges</p>
                </div>
                <span className="font-mono text-sm">≈{formatCurrency(Number(item.average))}</span>
                <Button size="sm" variant="outline" onClick={() => saveSubscription.mutate({ merchant: item.merchant, amount: Number(item.average), source: 'detected' })}>
                  Track
                </Button>
              </div>
            ))}
            {!subs.data?.subscriptions.length && !subs.data?.detected.length && (
              <p className="py-6 text-center text-xs text-muted-foreground">No tracked or detected subscriptions yet.</p>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function Metric({ icon: Icon, label, value, warn }: { icon: typeof CircleDollarSign; label: string; value: string; warn?: boolean }) {
  return (
    <div className="glass-card rounded-2xl p-5">
      <Icon className={`h-5 w-5 ${warn ? 'text-red-400' : 'text-primary'}`} />
      <p className="mt-4 text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 font-mono text-2xl font-bold">{value}</p>
    </div>
  );
}
function BriefMetric({ label, amount, currency }: { label: string; amount: number; currency: string }) {
  return (
    <div className="rounded-xl bg-muted/35 p-3">
      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1 truncate font-mono text-sm font-semibold">{formatCurrency(amount, currency)}</p>
    </div>
  );
}
function Empty({ icon: Icon, title, text }: { icon: typeof ShieldCheck; title: string; text: string }) {
  return (
    <div className="py-8 text-center">
      <Icon className="mx-auto h-8 w-8 text-primary" />
      <p className="mt-2 font-medium">{title}</p>
      <p className="text-xs text-muted-foreground">{text}</p>
    </div>
  );
}
