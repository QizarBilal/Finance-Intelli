import { useMemo, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { motion } from 'framer-motion';
import { useMutation } from '@tanstack/react-query';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { getApiErrorMessage } from '@/lib/api-client';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Zap, Loader2, Eye, EyeOff, CheckCircle2, Lock } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';

export default function ResetPassword() {
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const token = useMemo(() => new URLSearchParams(window.location.search).get('token') ?? '', []);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [done, setDone] = useState(false);

  const mutation = useMutation({
    mutationFn: (payload: { token: string; newPassword: string }) =>
      customFetch<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => setDone(true),
    onError: (err: unknown) => {
      toast({
        title: 'Reset failed',
        description: getApiErrorMessage(err, 'This reset link is invalid or expired.'),
        variant: 'destructive',
      });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      toast({ title: 'Missing token', description: 'Open the full reset link from your email.', variant: 'destructive' });
      return;
    }
    if (newPassword.length < 10 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      toast({ title: 'Weak password', description: 'Use at least 10 characters including a letter and a number.', variant: 'destructive' });
      return;
    }
    if (newPassword !== confirmPassword) {
      toast({ title: 'Mismatch', description: 'Passwords do not match.', variant: 'destructive' });
      return;
    }
    mutation.mutate({ token, newPassword });
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-6 relative overflow-hidden">
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[520px] h-[520px] bg-primary/10 rounded-full blur-[120px] pointer-events-none" />
      <motion.div
        className="w-full max-w-md z-10 glass-card rounded-2xl p-8"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
      >
        <div className="flex items-center gap-2.5 mb-8">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-primary via-primary to-primary/70 flex items-center justify-center shadow-lg shadow-primary/30">
            <Zap className="w-4 h-4 text-white" strokeWidth={2.5} />
          </div>
          <span className="font-display font-bold text-lg tracking-tight">Finance Intelli</span>
        </div>

        {done ? (
          <div className="text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/15 text-primary">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <h1 className="text-2xl font-display font-bold">Password updated</h1>
            <p className="text-sm text-muted-foreground">
              Your password has been changed and earlier sessions have been signed out for security.
            </p>
            <Button onClick={() => setLocation('/login')} className="w-full h-11 font-semibold">
              Sign in with new password
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-6">
              <h1 className="text-2xl font-display font-bold tracking-tight">Choose a new password</h1>
              <p className="text-sm text-muted-foreground mt-1">
                Create a strong password with at least 10 characters, letters, and numbers.
              </p>
            </div>
            {!token ? (
              <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive space-y-3">
                <p>No reset token found in this link.</p>
                <Link href="/forgot-password" className="inline-block underline font-medium">
                  Request a new password reset
                </Link>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="new-password">New password</Label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      id="new-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="At least 10 characters"
                      className="h-11 pl-9 pr-10 bg-card/60 border-border/60"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="confirm-new-password">Confirm password</Label>
                  <Input
                    id="confirm-new-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter your password"
                    className="h-11 bg-card/60 border-border/60"
                  />
                </div>
                <Button type="submit" className="w-full h-11 font-semibold" disabled={mutation.isPending}>
                  {mutation.isPending ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" /> Updating password…
                    </>
                  ) : (
                    'Update password'
                  )}
                </Button>
              </form>
            )}
          </>
        )}
      </motion.div>
    </div>
  );
}
