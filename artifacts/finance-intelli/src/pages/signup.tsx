import { useState } from 'react';
import { Link, useLocation } from 'wouter';
import { motion, AnimatePresence } from 'framer-motion';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { getApiErrorMessage, setToken } from '@/lib/api-client';
import { Zap, Loader2, ArrowRight, ArrowLeft, Globe, User, Lock, Briefcase, CheckCircle2, Eye, EyeOff } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { customFetch } from '@workspace/api-client-react/custom-fetch';

const CURRENCIES = [
  { code: 'INR', symbol: '₹', label: 'Indian Rupee (INR ₹)' },
  { code: 'USD', symbol: '$', label: 'US Dollar (USD $)' },
  { code: 'EUR', symbol: '€', label: 'Euro (EUR €)' },
  { code: 'GBP', symbol: '£', label: 'British Pound (GBP £)' },
  { code: 'AED', symbol: 'د.إ', label: 'UAE Dirham (AED)' },
  { code: 'SGD', symbol: 'S$', label: 'Singapore Dollar (SGD S$)' },
];

export default function Signup() {
  const { toast } = useToast();
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const { data: authConfig } = useQuery({
    queryKey: ['auth-check'],
    queryFn: () => customFetch<{ exists: boolean; signupMode?: 'open' | 'approval' }>('/api/auth/check', { responseType: 'json' }),
    staleTime: 60_000,
  });

  const isApprovalMode = authConfig?.signupMode === 'approval';

  const signupMutation = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      customFetch<{ token?: string; message?: string }>(
        isApprovalMode ? '/api/auth/signup-requests' : '/api/auth/register',
        { method: 'POST', responseType: 'json', body: JSON.stringify(data) },
      ),
  });

  const [submitted, setSubmitted] = useState(false);
  const [step, setStep] = useState(0);
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [form, setForm] = useState({
    name: '',
    email: '',
    username: '',
    password: '',
    confirmPassword: '',
    occupation: '',
    jobStatus: '',
    currency: 'INR',
    currencySymbol: '₹',
    theme: 'obsidian' as const,
  });

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((p) => ({ ...p, [k]: e.target.value }));

  const validateStep0 = () => {
    if (!form.name.trim()) return 'Full name is required.';
    if (!/^\S+@\S+\.\S+$/.test(form.email)) return 'Enter a valid email address.';
    if (form.username.length < 3) return 'Username must be at least 3 characters.';
    if (form.password.length < 10 || !/[A-Za-z]/.test(form.password) || !/\d/.test(form.password)) {
      return 'Use at least 10 characters with a letter and a number.';
    }
    if (form.password !== form.confirmPassword) return 'Passwords do not match.';
    return null;
  };

  const handleNext = (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateStep0();
    if (err) {
      toast({ title: 'Check your details', description: err, variant: 'destructive' });
      return;
    }
    setStep(1);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    signupMutation.mutate(
      {
        name: form.name,
        email: form.email,
        username: form.username,
        password: form.password,
        occupation: form.occupation || undefined,
        jobStatus: form.jobStatus || undefined,
        currency: form.currency,
        currencySymbol: form.currencySymbol,
        theme: form.theme,
      },
      {
        onSuccess: (res) => {
          setForm((current) => ({ ...current, password: '', confirmPassword: '' }));
          if (!isApprovalMode && res?.token) {
            setToken(res.token);
            queryClient.invalidateQueries();
            toast({ title: 'Workspace created', description: 'Welcome to Finance Intelli.' });
            setLocation('/command');
            return;
          }
          setSubmitted(true);
        },
        onError: (err: unknown) => {
          const msg = getApiErrorMessage(err, 'Something went wrong.');
          toast({ title: 'Sign up failed', description: msg, variant: 'destructive' });
          if (msg.toLowerCase().includes('username') || msg.toLowerCase().includes('email') || msg.toLowerCase().includes('exists')) {
            setStep(0);
          }
        },
      },
    );
  };

  return (
    <div className="min-h-screen bg-background flex overflow-hidden">
      <div className="hidden lg:flex flex-col justify-between w-[52%] relative bg-gradient-to-br from-[hsl(224,22%,5%)] to-[hsl(224,24%,9%)] p-12 overflow-hidden">
        <div className="absolute top-0 left-0 w-[600px] h-[600px] -translate-x-1/3 -translate-y-1/3 bg-primary/20 rounded-full blur-[100px] pointer-events-none" />
        <div className="absolute bottom-0 right-0 w-[400px] h-[400px] translate-x-1/4 translate-y-1/4 bg-primary/10 rounded-full blur-[80px] pointer-events-none" />

        <div className="flex items-center gap-3 z-10">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-primary via-primary to-primary/70 flex items-center justify-center shadow-lg shadow-primary/30">
            <Zap className="w-[18px] h-[18px] text-white" strokeWidth={2.5} />
          </div>
          <span className="font-display font-bold text-lg text-white/90 tracking-tight">Finance Intelli</span>
        </div>

        <motion.div className="z-10 space-y-8" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.6, delay: 0.1 }}>
          <div>
            <h1 className="text-5xl font-display font-bold text-white leading-tight tracking-tight">
              {isApprovalMode ? 'Request access to your' : 'Launch your personal'}
              <br />
              <span className="text-gradient">financial OS.</span>
            </h1>
            <p className="mt-4 text-white/50 text-base leading-relaxed max-w-sm">
              {isApprovalMode
                ? 'Confirm your email and the workspace owner reviews your request before provisioning.'
                : 'Create your private multi-currency ledger, connect automated bank alerts, and track wealth in minutes.'}
            </p>
          </div>

          <div className="space-y-3">
            {[
              { label: 'Create your account', desc: 'Encrypted session & isolated workspace', icon: User },
              { label: 'Choose currency & profile', desc: 'Pre-configured accounts & themes', icon: Briefcase },
            ].map((s, i) => (
              <div key={i} className={`flex items-center gap-3 transition-opacity duration-300 ${i > step ? 'opacity-30' : 'opacity-100'}`}>
                <div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-all ${i < step ? 'bg-primary/30' : i === step ? 'bg-primary/20 ring-2 ring-primary/50' : 'bg-white/5'}`}>
                  {i < step ? <CheckCircle2 className="w-4 h-4 text-primary" /> : <s.icon className={`w-4 h-4 ${i === step ? 'text-primary' : 'text-white/30'}`} />}
                </div>
                <div>
                  <p className={`text-sm font-medium ${i === step ? 'text-white' : 'text-white/50'}`}>{s.label}</p>
                  <p className="text-xs text-white/30">{s.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </motion.div>

        <p className="z-10 text-white/25 text-xs">
          Finance Intelli · {form.currency} · {isApprovalMode ? 'Owner reviewed access' : 'Instant self-serve SaaS onboarding'}
        </p>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center p-8 relative overflow-hidden">
        <div className="lg:hidden absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] bg-primary/10 rounded-full blur-[100px] pointer-events-none" />

        <div className="w-full max-w-sm z-10">
          <div className="lg:hidden flex items-center gap-2.5 mb-10">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-primary via-primary to-primary/70 flex items-center justify-center shadow-lg shadow-primary/30">
              <Zap className="w-4 h-4 text-white" strokeWidth={2.5} />
            </div>
            <span className="font-display font-bold text-lg tracking-tight">Finance Intelli</span>
          </div>

          {submitted ? (
            <div className="rounded-2xl border border-primary/20 bg-card/70 p-7 text-center shadow-xl">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <CheckCircle2 className="h-7 w-7" />
              </div>
              <h2 className="mt-5 text-2xl font-display font-bold">Check your inbox</h2>
              <p className="mt-2 text-sm leading-6 text-muted-foreground">
                We sent a confirmation link to finalize your registration request.
              </p>
              <Link href="/login" className="mt-6 inline-flex text-sm font-medium text-primary">
                Back to sign in
              </Link>
            </div>
          ) : (
            <>
              <div className="mb-8">
                <div className="flex items-center justify-between mb-3">
                  <div>
                    <h2 className="text-2xl font-display font-bold tracking-tight">
                      {step === 0 ? (isApprovalMode ? 'Request access' : 'Create your workspace') : 'Your preferences'}
                    </h2>
                    <p className="text-muted-foreground text-sm mt-0.5">
                      {step === 0 ? 'Step 1 of 2 — account credentials' : 'Step 2 of 2 — currency & profile'}
                    </p>
                  </div>
                  <span className="text-xs text-muted-foreground/60 font-mono">{step + 1}/2</span>
                </div>
                <div className="h-1 bg-muted rounded-full overflow-hidden">
                  <motion.div className="h-full bg-primary rounded-full" animate={{ width: step === 0 ? '50%' : '100%' }} transition={{ duration: 0.35 }} />
                </div>
              </div>

              <AnimatePresence mode="wait">
                {step === 0 && (
                  <motion.form
                    key="step0"
                    onSubmit={handleNext}
                    initial={{ opacity: 0, x: -16 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 16 }}
                    transition={{ duration: 0.25 }}
                    className="space-y-4"
                  >
                    <div className="space-y-1.5">
                      <Label htmlFor="name">Full Name</Label>
                      <Input id="name" autoComplete="name" value={form.name} onChange={set('name')} className="h-11 bg-card/60 border-border/60" placeholder="e.g. Alex Morgan" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="email">Work or Personal Email</Label>
                      <Input id="email" type="email" autoComplete="email" value={form.email} onChange={set('email')} className="h-11 bg-card/60 border-border/60" placeholder="you@example.com" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="username">Username</Label>
                      <div className="relative">
                        <User className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                        <Input id="username" autoComplete="username" value={form.username} onChange={set('username')} className="h-11 pl-9 bg-card/60 border-border/60" placeholder="e.g. alexm" />
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="password">Password</Label>
                      <div className="relative">
                        <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                        <Input
                          id="password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={form.password}
                          onChange={set('password')}
                          className="h-11 pl-9 pr-10 bg-card/60 border-border/60"
                          placeholder="10+ chars with letter & number"
                        />
                        <button type="button" onClick={() => setShowPassword((value) => !value)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="confirmPassword">Confirm Password</Label>
                      <div className="relative">
                        <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
                        <Input
                          id="confirmPassword"
                          type={showConfirmPassword ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={form.confirmPassword}
                          onChange={set('confirmPassword')}
                          className="h-11 pl-9 pr-10 bg-card/60 border-border/60"
                          placeholder="••••••••"
                        />
                        <button type="button" onClick={() => setShowConfirmPassword((value) => !value)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                          {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                    </div>
                    <Button type="submit" className="w-full h-11 mt-2 bg-primary hover:bg-primary/90 font-semibold shadow-md shadow-primary/25 gap-2">
                      Continue <ArrowRight className="w-4 h-4" />
                    </Button>
                  </motion.form>
                )}

                {step === 1 && (
                  <motion.form
                    key="step1"
                    onSubmit={handleSubmit}
                    initial={{ opacity: 0, x: -16 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 16 }}
                    transition={{ duration: 0.25 }}
                    className="space-y-4"
                  >
                    <div className="space-y-1.5">
                      <Label htmlFor="occupation">Occupation <span className="text-muted-foreground/60 text-xs">(optional)</span></Label>
                      <Input id="occupation" value={form.occupation} onChange={set('occupation')} className="h-11 bg-card/60 border-border/60" placeholder="e.g. Software Engineer" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="jobStatus">Employment <span className="text-muted-foreground/60 text-xs">(optional)</span></Label>
                      <Input id="jobStatus" value={form.jobStatus} onChange={set('jobStatus')} className="h-11 bg-card/60 border-border/60" placeholder="e.g. Full-time, Founder, Freelance" />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="currency">Primary Currency</Label>
                      <div className="relative">
                        <Globe className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <select
                          id="currency"
                          value={form.currency}
                          onChange={(e) => {
                            const match = CURRENCIES.find((c) => c.code === e.target.value) ?? CURRENCIES[0];
                            setForm((p) => ({ ...p, currency: match.code, currencySymbol: match.symbol }));
                          }}
                          className="w-full h-11 pl-9 pr-3 rounded-md border border-border/60 bg-card/60 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
                        >
                          {CURRENCIES.map((c) => (
                            <option key={c.code} value={c.code} className="bg-popover text-popover-foreground">
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="flex gap-3 pt-1">
                      <Button type="button" variant="outline" onClick={() => setStep(0)} className="gap-2 px-4">
                        <ArrowLeft className="w-4 h-4" /> Back
                      </Button>
                      <Button type="submit" disabled={signupMutation.isPending} className="flex-1 h-11 bg-primary hover:bg-primary/90 font-semibold shadow-md shadow-primary/25 gap-2">
                        {signupMutation.isPending ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" /> {isApprovalMode ? 'Submitting…' : 'Creating workspace…'}
                          </>
                        ) : (
                          <>
                            <Zap className="w-4 h-4" /> {isApprovalMode ? 'Request access' : 'Start free'}
                          </>
                        )}
                      </Button>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              <p className="mt-6 text-center text-sm text-muted-foreground">
                Already have an account?{' '}
                <Link href="/login" className="text-primary hover:text-primary/80 font-medium transition-colors">
                  Sign in →
                </Link>
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
