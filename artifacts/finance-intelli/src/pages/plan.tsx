import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, FileUp, PiggyBank, RefreshCw, ShieldCheck, TrendingUp } from 'lucide-react';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatCurrency } from '@/lib/utils';
import PagePurpose from '@/components/PagePurpose';
import { StatementImportPanel } from '@/components/PaytmStatementImport';

type Forecast = { currentBalance: number | null; dailyAverage: number | null; scheduledOutflow: number | null; projectedBalance: number | null; days: number; explanation: string; hasMixedCurrencies?: boolean; currencyBalances?: Array<{ currency: string; balance: number }> };

export default function Plan() {
  const [days, setDays] = useState('90');
  const [strategy, setStrategy] = useState('snowball');
  const forecast = useQuery({ queryKey: ['forecast', days], queryFn: () => customFetch<Forecast>(`/api/planning/forecast?days=${days}`, { responseType: 'json' }) });
  const debts = useQuery({ queryKey: ['debt-payoff', strategy], queryFn: () => customFetch<any>(`/api/planning/debt-payoff?strategy=${strategy}`, { responseType: 'json' }) });
  const projectedChange = (forecast.data?.projectedBalance ?? 0) - (forecast.data?.currentBalance ?? 0);

  return <div className="space-y-7 pb-10">
    <header><p className="text-xs font-semibold uppercase tracking-[.16em] text-primary">Plan ahead</p><h1 className="mt-1 text-3xl font-bold">Financial plan</h1><p className="mt-1 text-sm text-muted-foreground">Forecast cash flow, choose a debt strategy, and bring statement history into one reliable ledger.</p></header>
    <PagePurpose items={[
      { icon: TrendingUp, title: 'Forecast your runway', description: 'See upcoming cash flow before bills and income land.' },
      { icon: PiggyBank, title: 'Choose a debt strategy', description: 'Compare snowball and avalanche payoff approaches.' },
      { icon: FileUp, title: 'Import statement history', description: 'Turn past statements into one dependable ledger.' },
      { icon: ShieldCheck, title: 'Prepare with confidence', description: 'Spot shortfalls early and make a practical plan.' },
    ]} />
    <Tabs defaultValue="forecast">
      <TabsList className="grid w-full grid-cols-3 sm:w-auto"><TabsTrigger value="forecast">Forecast</TabsTrigger><TabsTrigger value="debt">Debt plan</TabsTrigger><TabsTrigger value="import">Import</TabsTrigger></TabsList>
      <TabsContent value="forecast" className="mt-5 space-y-4">
        <div className="flex items-end gap-3"><div className="space-y-1.5"><Label>Forecast window</Label><Select value={days} onValueChange={setDays}><SelectTrigger className="w-44"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="30">30 days</SelectItem><SelectItem value="90">90 days</SelectItem><SelectItem value="180">6 months</SelectItem><SelectItem value="365">1 year</SelectItem></SelectContent></Select></div><Button variant="outline" size="icon" onClick={() => forecast.refetch()}><RefreshCw className="h-4 w-4" /></Button></div>
        {forecast.data?.hasMixedCurrencies && <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4"><p className="font-medium">Forecast paused for mixed currencies</p><p className="mt-1 text-sm text-muted-foreground">Balances are shown separately. Add exchange rates before combining them into one forecast.</p><div className="mt-3 flex flex-wrap gap-4">{forecast.data.currencyBalances?.map(item => <span key={item.currency} className="font-mono text-sm font-semibold">{formatCurrency(item.balance, item.currency)}</span>)}</div></div>}
        <div className="grid gap-4 sm:grid-cols-3"><Metric label="Current cleared balance" value={forecast.data?.currentBalance ?? undefined} icon={PiggyBank} /><Metric label="Scheduled outflow" value={forecast.data?.scheduledOutflow ?? undefined} icon={CalendarClock} /><Metric label={`Projected in ${days} days`} value={forecast.data?.projectedBalance ?? undefined} icon={TrendingUp} /></div>
        {!forecast.data?.hasMixedCurrencies && (
          <div className="glass-card rounded-2xl p-5 text-sm text-muted-foreground space-y-2">
            <p className="font-medium text-foreground">How this is calculated</p>
            <p>{forecast.data?.explanation}</p>
            <div className="flex flex-wrap gap-6 pt-2">
              <p className={`font-mono font-semibold ${projectedChange >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {projectedChange >= 0 ? '+' : ''}{formatCurrency(projectedChange)} projected movement
              </p>
              {forecast.data?.dailyAverage != null && (
                <p className="font-mono text-foreground">
                  Daily avg: {forecast.data.dailyAverage >= 0 ? '+' : ''}{formatCurrency(forecast.data.dailyAverage)}/day
                </p>
              )}
            </div>
          </div>
        )}
      </TabsContent>
      <TabsContent value="debt" className="mt-5 space-y-4">
        <div className="max-w-xs space-y-1.5"><Label>Payoff strategy</Label><Select value={strategy} onValueChange={setStrategy}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="snowball">Snowball · smallest first</SelectItem><SelectItem value="avalanche">Avalanche · highest interest first</SelectItem></SelectContent></Select></div>
        {(debts.data?.order ?? []).length === 0 ? <div className="glass-card rounded-2xl p-12 text-center"><ShieldCheck className="mx-auto h-10 w-10 text-emerald-400" /><h2 className="mt-3 text-lg font-semibold">No debt accounts</h2><p className="text-sm text-muted-foreground">Add a loan or credit-card account to build a payoff order.</p></div> :
        <div className="space-y-3">{debts.data.order.map((debt: any, index: number) => <div key={debt.id} className="glass-card flex items-center gap-4 rounded-2xl p-4"><div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 font-bold text-primary">{index + 1}</div><div className="flex-1"><p className="font-semibold">{debt.name}</p><p className="text-xs text-muted-foreground">{debt.interestRate}% APR · minimum {formatCurrency(debt.minimumPayment)}</p></div><p className="font-mono font-bold">{formatCurrency(debt.balance)}</p></div>)}</div>}
      </TabsContent>
      <TabsContent value="import" className="mt-5">
        <div className="glass-card rounded-2xl p-5 sm:p-6">
          <StatementImportPanel active />
        </div>
      </TabsContent>
    </Tabs>
  </div>;
}
function Metric({ label, value, icon: Icon }: { label: string; value?: number; icon: typeof PiggyBank }) { return <div className="glass-card rounded-2xl p-5"><Icon className="h-5 w-5 text-primary" /><p className="mt-4 text-xs text-muted-foreground">{label}</p><p className="mt-1 font-mono text-2xl font-bold">{value == null ? '—' : formatCurrency(value)}</p></div>; }
