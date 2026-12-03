import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { getApiErrorMessage } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Check, CreditCard, ExternalLink, Loader2, ShieldCheck, Sparkles, Zap } from 'lucide-react';

interface PlanDefinition {
  id: 'starter' | 'pro' | 'wealth';
  name: string;
  tagline: string;
  monthlyUsdCents: number;
  annualUsdCents: number;
  monthlyInrPaise: number;
  annualInrPaise: number;
  features: string[];
}

interface BillingStatusResponse {
  currentPlan: 'starter' | 'pro' | 'wealth';
  subscription: {
    status: string;
    provider: string | null;
    interval: string;
    currency: string;
    currentPeriodEnd: string | null;
  };
  usage: {
    accounts: { used: number; limit: number };
    importBatchesThisMonth: { used: number; limit: number };
    receipts: { used: number; limit: number };
    bankSyncTokens: { used: number; limit: number };
  };
  plans: PlanDefinition[];
  providers: {
    stripe: boolean;
    razorpay: boolean;
  };
}

export default function Billing() {
  const { toast } = useToast();
  const [interval, setInterval] = useState<'monthly' | 'annual'>('monthly');
  const [currency, setCurrency] = useState<'INR' | 'USD'>('INR');

  const { data, isLoading } = useQuery({
    queryKey: ['billing-status'],
    queryFn: () => customFetch<BillingStatusResponse>('/api/billing/status', { responseType: 'json' }),
  });

  const checkoutMutation = useMutation({
    mutationFn: (payload: { plan: 'pro' | 'wealth'; interval: 'monthly' | 'annual'; provider?: 'stripe' | 'razorpay'; currency: 'INR' | 'USD' }) =>
      customFetch<{ url: string; provider: string }>('/api/billing/checkout', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify(payload),
      }),
    onSuccess: (res) => {
      window.location.assign(res.url);
    },
    onError: (err) => {
      toast({
        title: 'Checkout unavailable',
        description: getApiErrorMessage(err, 'Configure Stripe or Razorpay keys on the server to process upgrades.'),
        variant: 'destructive',
      });
    },
  });

  const portalMutation = useMutation({
    mutationFn: () => customFetch<{ url: string }>('/api/billing/portal', { method: 'POST', responseType: 'json' }),
    onSuccess: (res) => {
      window.location.assign(res.url);
    },
    onError: (err) => {
      toast({
        title: 'Portal unavailable',
        description: getApiErrorMessage(err, 'Unable to open customer portal.'),
        variant: 'destructive',
      });
    },
  });

  const formatPrice = (plan: PlanDefinition) => {
    if (plan.id === 'starter') return currency === 'INR' ? '₹0' : '$0';
    if (currency === 'INR') {
      const rupees = (interval === 'annual' ? plan.annualInrPaise / 12 : plan.monthlyInrPaise) / 100;
      return `₹${Math.round(rupees).toLocaleString('en-IN')}`;
    }
    const usd = (interval === 'annual' ? plan.annualUsdCents / 12 : plan.monthlyUsdCents) / 100;
    return `$${Math.round(usd)}`;
  };

  if (isLoading || !data) {
    return (
      <div className="space-y-6">
        <div className="h-10 w-64 rounded-xl bg-card/60 animate-pulse" />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-80 rounded-2xl bg-card/60 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const usageRows = [
    { label: 'Accounts', ...data.usage.accounts },
    { label: 'Imports this month', ...data.usage.importBatchesThisMonth },
    { label: 'Stored receipts', ...data.usage.receipts },
    { label: 'Bank-sync webhook tokens', ...data.usage.bankSyncTokens },
  ];

  return (
    <div className="space-y-8 pb-12">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-medium text-primary bg-primary/10 px-3 py-1 rounded-full mb-2">
            <CreditCard className="w-3.5 h-3.5" /> Subscription & Quotas
          </div>
          <h1 className="text-3xl font-display font-bold tracking-tight">Plans &amp; Billing</h1>
          <p className="text-muted-foreground text-sm mt-1">
            Manage your workspace tier, inspect metered quotas, and upgrade via Stripe or Razorpay.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl bg-card border border-border/60 p-1">
            {(['INR', 'USD'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCurrency(c)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${currency === c ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {c === 'INR' ? '₹ INR' : '$ USD'}
              </button>
            ))}
          </div>
          <div className="inline-flex rounded-xl bg-card border border-border/60 p-1">
            {(['monthly', 'annual'] as const).map((i) => (
              <button
                key={i}
                type="button"
                onClick={() => setInterval(i)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors capitalize ${interval === i ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
              >
                {i} {i === 'annual' && <span className="ml-1 opacity-80">(Save 20%)</span>}
              </button>
            ))}
          </div>
          {data.subscription.provider === 'stripe' && (
            <Button variant="outline" size="sm" onClick={() => portalMutation.mutate()} disabled={portalMutation.isPending} className="gap-1.5">
              {portalMutation.isPending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
              Manage in Stripe
            </Button>
          )}
        </div>
      </div>

      {/* Usage Strip */}
      <div className="glass-card rounded-2xl p-5">
        <div className="flex items-center justify-between mb-4">
          <div>
            <p className="text-sm font-semibold">Current Workspace Usage</p>
            <p className="text-xs text-muted-foreground">
              Active plan: <span className="text-foreground font-medium capitalize">{data.currentPlan}</span> ({data.subscription.status})
            </p>
          </div>
          <Badge variant="outline" className="gap-1.5 border-primary/30 text-primary bg-primary/10">
            <ShieldCheck className="w-3.5 h-3.5" />
            {data.providers.stripe || data.providers.razorpay ? 'Gateway Connected' : 'Keys Not Configured'}
          </Badge>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {usageRows.map((item) => {
            const pct = Math.min(100, Math.round((item.used / Math.max(1, item.limit)) * 100));
            return (
              <div key={item.label} className="rounded-xl bg-muted/40 border border-border/50 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-muted-foreground">{item.label}</span>
                  <span className="font-mono font-semibold">{item.used} / {item.limit}</span>
                </div>
                <div className="h-1.5 rounded-full bg-background overflow-hidden">
                  <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Pricing Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {data.plans.map((plan) => {
          const isCurrent = data.currentPlan === plan.id;
          const isPopular = plan.id === 'pro';
          return (
            <div
              key={plan.id}
              className={`glass-card rounded-2xl p-6 flex flex-col justify-between relative ${
                isPopular ? 'border-primary/40 ring-1 ring-primary/20' : ''
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-2">
                  <h2 className="text-xl font-display font-bold">{plan.name}</h2>
                  {isPopular && (
                    <Badge className="bg-primary text-primary-foreground gap-1">
                      <Sparkles className="w-3 h-3" /> Popular
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground min-h-[32px]">{plan.tagline}</p>

                <div className="my-6 flex items-baseline gap-1.5">
                  <span className="text-4xl font-display font-bold">{formatPrice(plan)}</span>
                  {plan.id !== 'starter' && <span className="text-xs text-muted-foreground">/ month{interval === 'annual' ? ', billed yearly' : ''}</span>}
                </div>

                <ul className="space-y-2.5 text-sm">
                  {plan.features.map((feat) => (
                    <li key={feat} className="flex items-start gap-2.5 text-muted-foreground">
                      <Check className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                      <span>{feat}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-6 mt-6 border-t border-border/50 space-y-2">
                {isCurrent ? (
                  <Button variant="outline" disabled className="w-full">
                    Current Plan
                  </Button>
                ) : plan.id === 'starter' ? (
                  <Button variant="ghost" disabled className="w-full text-muted-foreground">
                    Included Free
                  </Button>
                ) : (
                  <>
                    <Button
                      className="w-full gap-2 font-semibold"
                      disabled={checkoutMutation.isPending}
                      onClick={() =>
                        checkoutMutation.mutate({
                          plan: plan.id as 'pro' | 'wealth',
                          interval,
                          currency,
                        })
                      }
                    >
                      {checkoutMutation.isPending ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Zap className="w-4 h-4" />
                      )}
                      Upgrade to {plan.name}
                    </Button>
                    {data.providers.stripe && data.providers.razorpay && (
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={checkoutMutation.isPending}
                          onClick={() =>
                            checkoutMutation.mutate({ plan: plan.id as 'pro' | 'wealth', interval, provider: 'stripe', currency: 'USD' })
                          }
                        >
                          Pay via Stripe
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={checkoutMutation.isPending}
                          onClick={() =>
                            checkoutMutation.mutate({ plan: plan.id as 'pro' | 'wealth', interval, provider: 'razorpay', currency: 'INR' })
                          }
                        >
                          Pay via Razorpay
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
