import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart as BarChartIcon, Flame, Landmark, PieChart as PieChartIcon, TrendingUp } from 'lucide-react';
import {
  Area, AreaChart, Bar, BarChart, Cell, Pie, PieChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis, Legend,
} from 'recharts';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { formatCurrency } from '@/lib/utils';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Button } from '@/components/ui/button';

const COLORS = ['hsl(var(--primary))', 'hsl(var(--chart-2))', 'hsl(var(--chart-3))', 'hsl(var(--chart-4))', 'hsl(var(--chart-5))'];

type Account = { id: number; name: string; currency: string };

export default function Analytics() {
  const [period, setPeriod] = useState<'7d' | '30d' | '90d' | '12m' | 'ytd'>('30d');
  const [categoryType, setCategoryType] = useState<'expense' | 'income'>('expense');
  const [accountId, setAccountId] = useState<string>('all');

  const accounts = useQuery({
    queryKey: ['accounts'],
    queryFn: () => customFetch<Account[]>('/api/accounts', { responseType: 'json' }),
  });

  const selectedAccount = (accounts.data ?? []).find((a) => String(a.id) === accountId);
  const accountCurrencies = new Set((accounts.data ?? []).map((a) => a.currency || 'INR'));
  const hasMixedCurrencies = accountId === 'all' && accountCurrencies.size > 1;
  const currency = selectedAccount?.currency ?? ([...accountCurrencies][0] || 'INR');

  const accountParam = accountId !== 'all' ? `&accountId=${accountId}` : '';
  const groupBy = period === '12m' || period === 'ytd' ? 'month' : 'day';

  const { data: trends } = useQuery({
    queryKey: ['analytics-trends', period, groupBy, accountId],
    queryFn: () => customFetch<any[]>(`/api/analytics/trends?period=${period}&groupBy=${groupBy}${accountParam}`, { responseType: 'json' }),
  });
  const { data: catDataRaw } = useQuery({
    queryKey: ['analytics-categories', period, categoryType, accountId],
    queryFn: () => customFetch<any[]>(`/api/analytics/categories?period=${period}&type=${categoryType}${accountParam}`, { responseType: 'json' }),
  });
  const { data: heatmap } = useQuery({
    queryKey: ['analytics-heatmap', accountId],
    queryFn: () => customFetch<Array<{ date: string; amount: number }>>(`/api/analytics/heatmap?${accountId !== 'all' ? `accountId=${accountId}` : ''}`, { responseType: 'json' }),
  });

  const trendData = (trends || [])
    .map((point) => ({
      ...point,
      income: Number(point.income) || 0,
      expense: Number(point.expense) || 0,
      savings: Number(point.savings) || 0,
    }))
    .filter((point) => /^\d{4}-\d{2}-\d{2}$/.test(point.date));

  const categoryData = (catDataRaw || [])
    .map((category) => ({ ...category, amount: Number(category.amount) || 0 }))
    .filter((category) => category.amount > 0);

  const heatmapRows = (heatmap || []).slice(-60);
  const maxHeat = Math.max(...heatmapRows.map((d) => Number(d.amount) || 0), 1);

  const compactCurrency = (value: number) =>
    new Intl.NumberFormat('en-IN', { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 1 }).format(Number(value) || 0);
  const dateLabel = (value: string) =>
    new Date(`${value}T12:00:00`).toLocaleDateString('en-IN', groupBy === 'month' ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' });

  return (
    <div className="space-y-8 pb-10">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-bold tracking-tight">Analytics</h1>
          <p className="text-muted-foreground mt-1">Deep dive into your financial patterns.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Select value={accountId} onValueChange={setAccountId}>
            <SelectTrigger className="w-[175px] glass-card border-none bg-card/40">
              <Landmark className="w-4 h-4 mr-2 text-muted-foreground" />
              <SelectValue placeholder="All Accounts" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Accounts</SelectItem>
              {(accounts.data ?? []).map((acc) => (
                <SelectItem key={acc.id} value={String(acc.id)}>{acc.name} ({acc.currency})</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={period} onValueChange={(v: any) => setPeriod(v)}>
            <SelectTrigger className="w-[150px] glass-card border-none bg-card/40">
              <SelectValue placeholder="Select period" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7d">Last 7 Days</SelectItem>
              <SelectItem value="30d">Last 30 Days</SelectItem>
              <SelectItem value="90d">Last 3 Months</SelectItem>
              <SelectItem value="ytd">Year to Date</SelectItem>
              <SelectItem value="12m">Last 12 Months</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {hasMixedCurrencies && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-muted-foreground">
          You have accounts in multiple currencies. Select a specific account above for currency-exact analytics.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="glass-card rounded-2xl p-6 lg:col-span-2">
          <div className="flex items-center gap-2 mb-6">
            <TrendingUp className="w-5 h-5 text-primary" />
            <h2 className="text-lg font-semibold">Cash Flow</h2>
          </div>
          <div className="h-[300px] w-full">
            {trendData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData} margin={{ top: 10, right: 10, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="colorInc" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="colorExp" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="hsl(var(--destructive))" stopOpacity={0.3} />
                      <stop offset="95%" stopColor="hsl(var(--destructive))" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }} tickFormatter={dateLabel} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }} tickFormatter={compactCurrency} width={72} />
                  <Tooltip
                    contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px' }}
                    formatter={(value: number) => formatCurrency(value, currency)}
                    labelFormatter={(label) => dateLabel(String(label))}
                  />
                  <Legend />
                  <Area type="monotone" dataKey="income" name="Income" stroke="hsl(var(--primary))" fill="url(#colorInc)" strokeWidth={2} />
                  <Area type="monotone" dataKey="expense" name="Expense" stroke="hsl(var(--destructive))" fill="url(#colorExp)" strokeWidth={2} />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No data available</div>
            )}
          </div>
        </div>

        <div className="glass-card rounded-2xl p-6">
          <div className="flex items-center justify-between gap-2 mb-6">
            <div className="flex items-center gap-2">
              <PieChartIcon className="w-5 h-5 text-primary" />
              <h2 className="text-lg font-semibold">By Category</h2>
            </div>
            <div className="flex gap-1">
              <Button size="sm" variant={categoryType === 'expense' ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => setCategoryType('expense')}>
                Expenses
              </Button>
              <Button size="sm" variant={categoryType === 'income' ? 'default' : 'outline'} className="h-7 text-xs" onClick={() => setCategoryType('income')}>
                Income
              </Button>
            </div>
          </div>
          <div className="h-[240px] w-full relative">
            {categoryData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={categoryData} cx="50%" cy="50%" innerRadius={65} outerRadius={88} paddingAngle={4} dataKey="amount" nameKey="category">
                    {categoryData.map((_entry, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    formatter={(value: number) => formatCurrency(value, currency)}
                    contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px' }}
                  />
                </PieChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No data available</div>
            )}
          </div>
          {categoryData.length > 0 && (
            <div className="mt-4 max-h-44 overflow-y-auto space-y-2 pr-1">
              {categoryData.map((cat, i) => (
                <div key={cat.category} className="flex items-center justify-between text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: COLORS[i % COLORS.length] }} />
                    <span className="truncate">{cat.category}</span>
                    <span className="text-xs text-muted-foreground">({cat.percentage}%)</span>
                  </div>
                  <div className="font-mono shrink-0">{formatCurrency(cat.amount, currency)}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="glass-card rounded-2xl p-6">
          <div className="flex items-center gap-2 mb-6">
            <BarChartIcon className="w-5 h-5 text-primary" />
            <h2 className="text-lg font-semibold">Savings &amp; Growth</h2>
          </div>
          <div className="h-[250px] w-full">
            {trendData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trendData} margin={{ top: 10, right: 0, left: 0, bottom: 0 }}>
                  <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 12, fill: 'hsl(var(--muted-foreground))' }} tickFormatter={dateLabel} />
                  <Tooltip
                    cursor={{ fill: 'hsl(var(--muted)/0.3)' }}
                    contentStyle={{ backgroundColor: 'hsl(var(--card))', borderColor: 'hsl(var(--border))', borderRadius: '8px' }}
                    formatter={(value: number) => formatCurrency(value, currency)}
                    labelFormatter={(label) => dateLabel(String(label))}
                  />
                  <Bar dataKey="savings" name="Net Saved" radius={[4, 4, 0, 0]}>
                    {trendData.map((point, index) => (
                      <Cell key={index} fill={point.savings >= 0 ? 'hsl(var(--primary))' : 'hsl(var(--destructive))'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-muted-foreground text-sm">No data available</div>
            )}
          </div>
        </div>

        <div className="glass-card rounded-2xl p-6 lg:col-span-2">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div className="flex items-center gap-2">
              <Flame className="w-5 h-5 text-primary" />
              <h2 className="text-lg font-semibold">Spending intensity (recent active days)</h2>
            </div>
            <span className="text-xs text-muted-foreground">{heatmapRows.length} spending days in past year</span>
          </div>
          {heatmapRows.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {heatmapRows.map((day) => {
                const ratio = Math.min(1, Number(day.amount) / maxHeat);
                const opacity = 0.2 + ratio * 0.8;
                return (
                  <div
                    key={day.date}
                    title={`${day.date}: ${formatCurrency(day.amount, currency)}`}
                    className="h-5 w-5 rounded-sm border border-border/30"
                    style={{ backgroundColor: `hsl(var(--primary) / ${opacity.toFixed(2)})` }}
                  />
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No expense activity recorded in the trailing 12 months.</p>
          )}
        </div>
      </div>
    </div>
  );
}
