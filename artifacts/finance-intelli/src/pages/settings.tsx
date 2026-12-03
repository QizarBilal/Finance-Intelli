import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLogout, useGetMe, useUpdateProfile } from '@workspace/api-client-react';
import { clearToken } from '@/lib/api-client';
import { useLocation } from 'wouter';
import { LogOut, User, Palette, Database, RotateCcw, AlertTriangle, Download, Loader2, Check, BellRing, Smartphone, KeyRound, MonitorSmartphone, CreditCard, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  Dialog, DialogContent, DialogHeader,
  DialogTitle, DialogFooter,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { appThemes, applyTheme, resolveTheme, type AppThemeId } from '@/lib/themes';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { Switch } from '@/components/ui/switch';

type AlertPreferences = { lowBalance?: boolean; bills?: boolean; budgets?: boolean; subscriptions?: boolean; lowBalanceThreshold?: number };

export default function Settings() {
  const logout = useLogout();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const { data: profile } = useGetMe();
  const updateProfile = useUpdateProfile();
  const alerts = useQuery({ queryKey: ['notification-preferences'], queryFn: () => customFetch<{ preferences?: AlertPreferences }>('/api/notifications', { responseType: 'json' }) });
  const pushSettings = useQuery({ queryKey: ['push-public-key'], queryFn: () => customFetch<{ enabled: boolean; publicKey: string | null }>('/api/push/public-key', { responseType: 'json' }) });
  const sendTestAlert = useMutation({
    mutationFn: () => customFetch('/api/notifications/test', { method: 'POST', responseType: 'json' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      toast({ title: 'Test notification sent', description: 'Check the bell in the top bar.' });
    },
    onError: (err: unknown) => toast({ title: 'Test failed', description: err instanceof Error ? err.message : 'Try again.', variant: 'destructive' }),
  });
  const [pushBusy, setPushBusy] = useState(false);
  const saveAlerts = useMutation({ mutationFn: (preferences: AlertPreferences) => customFetch<AlertPreferences>('/api/notification-preferences', { method: 'PUT', responseType: 'json', body: JSON.stringify(preferences) }), onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['notification-preferences'] }); queryClient.invalidateQueries({ queryKey: ['command-center'] }); toast({ title: 'Alert preferences saved' }); }, onError: (error: Error) => toast({ title: 'Could not save alert preferences', description: error.message, variant: 'destructive' }) });
  const setAlert = (key: keyof AlertPreferences, value: boolean | number) => {
    const current = alerts.data?.preferences ?? {};
    saveAlerts.mutate({ lowBalance: current.lowBalance !== false, bills: current.bills !== false, budgets: current.budgets !== false, subscriptions: current.subscriptions !== false, lowBalanceThreshold: Number(current.lowBalanceThreshold ?? 500), [key]: value });
  };
  const togglePush = async () => {
    setPushBusy(true);
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser does not support push notifications.');
      const base = import.meta.env.BASE_URL.replace(/\/$/, '');
      const registration = await navigator.serviceWorker.register(`${base}/sw.js`);
      let subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await customFetch('/api/push/subscriptions', { method: 'DELETE', responseType: 'json', body: JSON.stringify({ endpoint: subscription.endpoint }) });
        await subscription.unsubscribe();
        toast({ title: 'Browser notifications turned off' });
      } else {
        if (!pushSettings.data?.enabled || !pushSettings.data.publicKey) throw new Error('Browser notifications are temporarily unavailable. Contact the workspace owner.');
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('Allow notifications in your browser to turn them on.');
        const applicationServerKey = Uint8Array.from(atob(pushSettings.data.publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
        await customFetch('/api/push/subscriptions', { method: 'POST', responseType: 'json', body: JSON.stringify(subscription.toJSON()) });
        toast({ title: 'Browser notifications turned on', description: 'Important account updates can now reach this browser.' });
      }
    } catch (error) { toast({ title: 'Notification setting could not be changed', description: error instanceof Error ? error.message : 'Try again.', variant: 'destructive' }); }
    finally { setPushBusy(false); }
  };

  const [isResetting, setIsResetting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);
  const [pwForm, setPwForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editOccupation, setEditOccupation] = useState('');
  const [editJobStatus, setEditJobStatus] = useState('');
  const [editTimezone, setEditTimezone] = useState('Asia/Kolkata');
  const [editWeekStarts, setEditWeekStarts] = useState<'monday' | 'sunday'>('monday');
  const [themeOpen, setThemeOpen] = useState(false);
  const [activeTheme, setActiveTheme] = useState<AppThemeId>(() => resolveTheme());
  const [threshold, setThreshold] = useState('500');
  useEffect(() => { if (alerts.data?.preferences?.lowBalanceThreshold != null) setThreshold(String(alerts.data.preferences.lowBalanceThreshold)); }, [alerts.data?.preferences?.lowBalanceThreshold]);

  const sessions = useQuery({
    queryKey: ['auth-sessions'],
    queryFn: () => customFetch<Array<{ id: number; userAgent?: string | null; ipAddress?: string | null; current?: boolean; createdAt: string }>>('/api/auth/sessions', { responseType: 'json' }),
  });

  const revokeSession = useMutation({
    mutationFn: (id: number) => customFetch(`/api/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['auth-sessions'] });
      toast({ title: 'Session revoked' });
    },
    onError: (err: Error) => toast({ title: 'Could not revoke session', description: err.message, variant: 'destructive' }),
  });

  const changePassword = useMutation({
    mutationFn: () => customFetch('/api/auth/password', { method: 'PATCH', responseType: 'json', body: JSON.stringify({ currentPassword: pwForm.currentPassword, newPassword: pwForm.newPassword }) }),
    onSuccess: () => {
      setPwOpen(false);
      setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      queryClient.invalidateQueries({ queryKey: ['auth-sessions'] });
      toast({ title: 'Password updated', description: 'Other active sessions were signed out.' });
    },
    onError: (err: Error) => toast({ title: 'Password change failed', description: err.message, variant: 'destructive' }),
  });

  const openEdit = () => {
    setEditName(profile?.name ?? '');
    setEditOccupation(profile?.occupation ?? '');
    setEditJobStatus(profile?.jobStatus ?? '');
    setEditTimezone((profile as any)?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'Asia/Kolkata');
    setEditWeekStarts(((profile as any)?.weekStarts === 'sunday' ? 'sunday' : 'monday'));
    setEditOpen(true);
  };

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    updateProfile.mutate(
      { data: { name: editName, occupation: editOccupation, jobStatus: editJobStatus, weekStarts: editWeekStarts, ...(editTimezone ? { timezone: editTimezone } : {}) } as any },
      {
        onSuccess: () => {
          queryClient.invalidateQueries();
          setEditOpen(false);
          toast({ title: 'Profile updated', description: 'Your details have been saved.' });
        },
        onError: () => {
          toast({ title: 'Error', description: 'Could not update profile.', variant: 'destructive' });
        },
      }
    );
  };

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const base = import.meta.env.BASE_URL.replace(/\/$/, '');
      const response = await fetch(`${base}/api/privacy/export`, { credentials: 'include' });
      if (!response.ok) throw new Error('Your data could not be downloaded. Please sign in again and retry.');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `finance-intelli-data-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);

      toast({ title: 'Export complete', description: 'Your full financial data archive has been downloaded.' });
    } catch (error) {
      toast({ title: 'Export failed', description: error instanceof Error ? error.message : 'Could not export data. Try again.', variant: 'destructive' });
    } finally {
      setIsExporting(false);
    }
  };

  const handleLogout = () => {
    logout.mutate(undefined, {
      onSuccess: () => { clearToken(); queryClient.clear(); setLocation('/login'); }
    });
  };

  const selectTheme = (theme: AppThemeId) => {
    applyTheme(theme);
    setActiveTheme(theme);
  };

  const handleResetData = async () => {
    setIsResetting(true);
    try {
      await customFetch('/api/reset', { method: 'DELETE', responseType: 'json' });
      await queryClient.invalidateQueries();
      toast({ title: 'Data reset', description: 'All your financial data has been cleared.' });
    } catch (error) {
      toast({
        title: 'Reset failed',
        description: error instanceof Error ? error.message : 'Could not reset data. Please try again.',
        variant: 'destructive',
      });
    } finally {
      setIsResetting(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletePassword) return;
    setIsDeletingAccount(true);
    try {
      await customFetch('/api/privacy/account', {
        method: 'DELETE',
        body: JSON.stringify({ password: deletePassword }),
      });
      clearToken();
      queryClient.clear();
      toast({ title: 'Account deleted', description: 'Your profile has been permanently removed.' });
      setLocation('/login');
    } catch (error) {
      toast({
        title: 'Could not delete account',
        description: error instanceof Error ? error.message : 'Check your password and try again.',
        variant: 'destructive',
      });
    } finally {
      setIsDeletingAccount(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-8">
      <div>
        <h1 className="text-3xl font-display font-bold tracking-tight">Settings</h1>
        <p className="text-muted-foreground mt-1">Manage your app preferences and account.</p>
      </div>

      <div className="glass-card rounded-2xl overflow-hidden divide-y divide-border/50">

        {/* Profile */}
        <div className="p-6 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
              <User className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-lg">Profile Details</h3>
              <p className="text-sm text-muted-foreground">
                {profile?.name ? `${profile.name}${profile.occupation ? ` · ${profile.occupation}` : ''}` : 'Update your name, occupation, and basic info'}
              </p>
            </div>
          </div>
          <Button variant="outline" onClick={openEdit}>Edit Profile</Button>
        </div>

        {/* Appearance */}
        <div className="p-6 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
              <Palette className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-lg">Appearance</h3>
              <p className="text-sm text-muted-foreground">Choose from eight complete visual styles</p>
            </div>
          </div>
          <Button variant="outline" onClick={() => setThemeOpen(true)}>Change theme</Button>
        </div>

        {/* Alerts */}
        <div className="p-6">
          <div className="mb-5 flex items-start gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10"><BellRing className="h-5 w-5 text-primary" /></div>
            <div><h3 className="text-lg font-medium">What should need your attention?</h3><p className="text-sm text-muted-foreground">Choose which items appear in your Today action queue.</p></div>
          </div>
          <div className="space-y-3 sm:pl-14">
            <AlertToggle label="Upcoming bills" description="Reminders due within the next 7 days" checked={alerts.data?.preferences?.bills !== false} disabled={saveAlerts.isPending || alerts.isLoading} onChange={value => setAlert('bills', value)} />
            <AlertToggle label="Budget warnings" description="Categories approaching or past a budget limit" checked={alerts.data?.preferences?.budgets !== false} disabled={saveAlerts.isPending || alerts.isLoading} onChange={value => setAlert('budgets', value)} />
            <AlertToggle label="Low balances" description="Accounts below your chosen amount" checked={alerts.data?.preferences?.lowBalance !== false} disabled={saveAlerts.isPending || alerts.isLoading} onChange={value => setAlert('lowBalance', value)} />
            <div className="flex flex-col gap-2 rounded-xl bg-muted/30 p-3 sm:flex-row sm:items-center sm:justify-between"><div><p className="text-sm font-medium">Low balance threshold</p><p className="text-xs text-muted-foreground">The amount is interpreted in each account’s own currency.</p></div><div className="flex items-center gap-2"><Input aria-label="Low balance threshold" type="number" min="0" step="100" className="h-9 w-32" value={threshold} disabled={saveAlerts.isPending || alerts.isLoading} onChange={event => setThreshold(event.target.value)} onBlur={() => { const value = Number(threshold); if (!Number.isFinite(value) || value < 0) { setThreshold('500'); setAlert('lowBalanceThreshold', 500); } else setAlert('lowBalanceThreshold', value); }} /></div></div>
            <p className="text-xs text-muted-foreground">These are in-app reminders and warnings. Finance Intelli does not send payments or contact your bank.</p>
          </div>
        </div>

        {/* Browser push */}
        <div className="p-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4"><div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10"><Smartphone className="h-5 w-5 text-primary" /></div><div><h3 className="text-lg font-medium">Browser &amp; In-App Notifications</h3><p className="text-sm text-muted-foreground">Test your real-time alert feed or enable browser push notifications.</p></div></div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => sendTestAlert.mutate()} disabled={sendTestAlert.isPending} className="gap-1.5">
              {sendTestAlert.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Send test alert
            </Button>
            <Button variant="outline" size="sm" onClick={togglePush} disabled={pushBusy || pushSettings.isLoading || !pushSettings.data?.enabled}>{pushBusy ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin"/> : <BellRing className="mr-2 h-3.5 w-3.5"/>}{typeof Notification !== 'undefined' && Notification.permission === 'granted' ? 'Manage push' : 'Enable push'}</Button>
          </div>
        </div>

        {/* Subscription & Billing */}
        <div className="p-6 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
              <CreditCard className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-lg">Plans &amp; Billing</h3>
              <p className="text-sm text-muted-foreground">
                Current tier: <span className="capitalize font-medium text-foreground">{((profile as any)?.plan as string) || 'starter'}</span> · Manage upgrades via Stripe or Razorpay
              </p>
            </div>
          </div>
          <Button variant="outline" onClick={() => setLocation('/billing')}>Manage plan</Button>
        </div>

        {/* Export */}
        <div className="p-6 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
              <Database className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-lg">Export Data</h3>
              <p className="text-sm text-muted-foreground">Download all your financial data as JSON</p>
            </div>
          </div>
          <Button variant="outline" onClick={handleExport} disabled={isExporting} className="gap-2">
            {isExporting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {isExporting ? 'Exporting…' : 'Export Data'}
          </Button>
        </div>

        {/* Security & Password */}
        <div className="p-6 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center">
              <KeyRound className="w-5 h-5 text-primary" />
            </div>
            <div>
              <h3 className="font-medium text-lg">Password &amp; Security</h3>
              <p className="text-sm text-muted-foreground">Update your password and sign out other devices</p>
            </div>
          </div>
          <Button variant="outline" onClick={() => setPwOpen(true)}>Change password</Button>
        </div>

        {/* Active Sessions */}
        {(sessions.data ?? []).length > 0 && (
          <div className="p-6 space-y-3">
            <div className="flex items-center gap-3">
              <MonitorSmartphone className="w-5 h-5 text-primary" />
              <div>
                <h3 className="font-medium text-lg">Active sessions</h3>
                <p className="text-xs text-muted-foreground">Devices currently signed into your profile.</p>
              </div>
            </div>
            <div className="space-y-2 sm:pl-8">
              {sessions.data!.map((s) => (
                <div key={s.id} className="flex items-center justify-between gap-3 rounded-xl bg-muted/30 p-3 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {s.current ? 'This device (current)' : 'Signed-in device'} {s.ipAddress ? `· ${s.ipAddress}` : ''}
                    </p>
                    <p className="truncate text-muted-foreground">
                      {s.userAgent || 'Browser session'} · {new Date(s.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                  {!s.current && (
                    <Button size="sm" variant="ghost" className="text-destructive shrink-0" onClick={() => revokeSession.mutate(s.id)}>
                      Revoke
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

      </div>

      {/* Danger Zone */}
      <div className="glass-card rounded-2xl p-6 border-destructive/20 border space-y-6">
        <div>
          <h3 className="font-medium text-lg text-destructive mb-1">Danger Zone</h3>
          <p className="text-sm text-muted-foreground">Irreversible actions — proceed with caution.</p>
        </div>

        <div className="flex items-start justify-between gap-4 p-4 rounded-xl bg-orange-500/5 border border-orange-500/20">
          <div className="flex items-start gap-3">
            <RotateCcw className="w-5 h-5 text-orange-400 mt-0.5 shrink-0" />
            <div>
              <h4 className="font-medium text-sm text-orange-300">Reset All Data</h4>
              <p className="text-xs text-muted-foreground mt-0.5">
                Wipes all transactions, budgets, goals, reminders and categories. Your login stays intact.
              </p>
            </div>
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="outline" size="sm" className="shrink-0 border-orange-500/40 text-orange-400 hover:bg-orange-500/10">
                Reset Data
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="flex items-center gap-2">
                  <AlertTriangle className="w-5 h-5 text-orange-400" />
                  Reset all data?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  This will permanently delete every transaction, budget, goal, reminder, and category.
                  Your account credentials remain. <strong>This cannot be undone.</strong>
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={handleResetData} disabled={isResetting} className="bg-orange-500 hover:bg-orange-600 text-white">
                  {isResetting ? 'Resetting…' : 'Yes, reset everything'}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        <div className="flex gap-3">
          <Button variant="destructive" className="flex-1 sm:flex-none" onClick={() => { setDeletePassword(''); setDeleteOpen(true); }}>
            Delete Account
          </Button>
          <Button variant="secondary" onClick={handleLogout} className="flex items-center gap-2">
            <LogOut className="w-4 h-4" /> Log Out
          </Button>
        </div>
      </div>

      <Dialog open={deleteOpen} onOpenChange={(open) => { setDeleteOpen(open); if (!open) setDeletePassword(''); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="w-5 h-5" />
              Delete your account permanently?
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleDeleteAccount} className="space-y-4 py-2">
            <p className="text-sm text-muted-foreground">
              This action removes your profile and revokes your session. Export your JSON archive first if you need a backup.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="delete-account-password">Confirm your password</Label>
              <Input
                id="delete-account-password"
                type="password"
                required
                autoComplete="current-password"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Enter current password"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteOpen(false)}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={isDeletingAccount || !deletePassword}>
                {isDeletingAccount ? 'Deleting…' : 'Delete Account'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Edit Profile Dialog */}
      <Dialog open={themeOpen} onOpenChange={setThemeOpen}>
        <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Change theme</DialogTitle>
            <p className="text-sm text-muted-foreground">Choose a complete visual system. Your selection is applied instantly and remembered on this device.</p>
          </DialogHeader>
          <div className="grid gap-3 py-2 sm:grid-cols-2">
            {appThemes.map((theme) => {
              const selected = activeTheme === theme.id;
              return (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => selectTheme(theme.id)}
                  className={`group rounded-2xl border p-4 text-left transition-all hover:-translate-y-0.5 hover:shadow-lg ${selected ? 'border-primary bg-primary/10 ring-2 ring-primary/20' : 'border-border bg-card/70 hover:border-primary/40'}`}
                  aria-pressed={selected}
                >
                  <div className="mb-4 flex h-16 overflow-hidden rounded-xl border border-black/10 shadow-inner">
                    <span className="flex-[2]" style={{ background: theme.colors[0] }} />
                    <span className="flex-1" style={{ background: theme.colors[1] }} />
                    <span className="flex-1" style={{ background: theme.colors[2] }} />
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="font-semibold">{theme.name}</h3>
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground">{theme.mode}</span>
                      </div>
                      <p className="mt-1 text-xs leading-5 text-muted-foreground">{theme.description}</p>
                    </div>
                    {selected && <Check className="mt-0.5 h-5 w-5 shrink-0 text-primary" />}
                  </div>
                </button>
              );
            })}
          </div>
          <DialogFooter><Button onClick={() => setThemeOpen(false)}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Edit Profile</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveProfile} className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="edit-name">Full Name</Label>
              <Input
                id="edit-name"
                value={editName}
                onChange={e => setEditName(e.target.value)}
                placeholder="Enter your name"
                className="bg-background/50"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-occupation">Occupation</Label>
              <Input
                id="edit-occupation"
                value={editOccupation}
                onChange={e => setEditOccupation(e.target.value)}
                placeholder="e.g. Software Engineer"
                className="bg-background/50"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-jobstatus">Job Status</Label>
              <Input
                id="edit-jobstatus"
                value={editJobStatus}
                onChange={e => setEditJobStatus(e.target.value)}
                placeholder="e.g. Full-time, Freelance"
                className="bg-background/50"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="edit-timezone">Time zone (IANA)</Label>
                <Input
                  id="edit-timezone"
                  value={editTimezone}
                  onChange={e => setEditTimezone(e.target.value)}
                  placeholder="Asia/Kolkata"
                  className="bg-background/50"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Week starts on</Label>
                <Select value={editWeekStarts} onValueChange={v => setEditWeekStarts(v as 'monday' | 'sunday')}>
                  <SelectTrigger className="bg-background/50"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="monday">Monday</SelectItem>
                    <SelectItem value="sunday">Sunday</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setEditOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={updateProfile.isPending} className="gap-2">
                {updateProfile.isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                Save Changes
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={pwOpen} onOpenChange={(open) => { setPwOpen(open); if (!open) setPwForm({ currentPassword: '', newPassword: '', confirmPassword: '' }); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Change password</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4 py-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (pwForm.newPassword.length < 10) {
                toast({ title: 'Password too short', description: 'Use at least 10 characters.', variant: 'destructive' });
                return;
              }
              if (pwForm.newPassword !== pwForm.confirmPassword) {
                toast({ title: 'Passwords do not match', variant: 'destructive' });
                return;
              }
              changePassword.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="pw-current">Current password</Label>
              <Input id="pw-current" type="password" required value={pwForm.currentPassword} onChange={(e) => setPwForm((p) => ({ ...p, currentPassword: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pw-new">New password</Label>
              <Input id="pw-new" type="password" required value={pwForm.newPassword} onChange={(e) => setPwForm((p) => ({ ...p, newPassword: e.target.value }))} placeholder="At least 10 characters" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="pw-confirm">Confirm new password</Label>
              <Input id="pw-confirm" type="password" required value={pwForm.confirmPassword} onChange={(e) => setPwForm((p) => ({ ...p, confirmPassword: e.target.value }))} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPwOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={changePassword.isPending}>Update password</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AlertToggle({ label, description, checked, disabled, onChange }: { label: string; description: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return <div className="flex items-center justify-between gap-4 rounded-xl bg-muted/30 p-3"><div><p className="text-sm font-medium">{label}</p><p className="text-xs text-muted-foreground">{description}</p></div><Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={label} /></div>;
}
