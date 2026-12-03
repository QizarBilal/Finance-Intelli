import { useState } from 'react';
import {
  useListReminders, useCreateReminder, useUpdateReminder,
  useCompleteReminder, useDeleteReminder, Reminder,
} from '@workspace/api-client-react';
import { DatePicker } from '@/components/ui/date-picker';
import { Plus, CheckCircle2, Clock, Trash2, Edit, Repeat2, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatCurrency, formatDate } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { getApiErrorMessage } from '@/lib/api-client';

type Account = { id: number; name: string; currency: string };
type RecurringRule = { id: number; entityType: string; entityId: number; frequency: string; nextRunAt: string; mode: string; status: string; occurrenceCount: number };

export default function Reminders() {
  const { data: remindersData } = useListReminders();
  const reminders = (Array.isArray(remindersData) ? remindersData : []) as Reminder[];
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const completeReminder = useCompleteReminder();
  const deleteReminder = useDeleteReminder();

  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => customFetch<Account[]>('/api/accounts', { responseType: 'json' }) });
  const recurring = useQuery({ queryKey: ['recurring-rules'], queryFn: () => customFetch<RecurringRule[]>('/api/recurring', { responseType: 'json' }) });

  const processRecurring = useMutation({
    mutationFn: () => customFetch<{ processed: number }>('/api/recurring/process', { method: 'POST', responseType: 'json', body: '{}' }),
    onSuccess: (res) => {
      queryClient.invalidateQueries();
      toast({ title: res.processed ? `${res.processed} recurring item(s) processed` : 'No recurring schedules due right now' });
    },
    onError: (err) => toast({ title: 'Could not process recurring schedules', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' }),
  });
  const skipRecurring = useMutation({
    mutationFn: (id: number) => customFetch(`/api/recurring/${id}/skip`, { method: 'POST', responseType: 'json', body: '{}' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['recurring-rules'] });
      toast({ title: 'Next occurrence skipped' });
    },
    onError: (err) => toast({ title: 'Could not skip occurrence', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' }),
  });
  const deleteRecurring = useMutation({
    mutationFn: (id: number) => customFetch(`/api/recurring/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['recurring-rules'] });
      toast({ title: 'Recurring schedule removed' });
    },
    onError: (err) => toast({ title: 'Could not remove schedule', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' }),
  });

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingReminder, setEditingReminder] = useState<Reminder | null>(null);
  const [payReminder, setPayReminder] = useState<Reminder | null>(null);
  const [payAccountId, setPayAccountId] = useState('');
  const [payAmount, setPayAmount] = useState('');

  const payAndComplete = useMutation({
    mutationFn: async () => {
      if (!payReminder) return;
      const amt = Number(payAmount);
      if (!Number.isFinite(amt) || amt <= 0) throw new Error('Enter a positive payment amount.');
      await customFetch('/api/transactions', {
        method: 'POST',
        responseType: 'json',
        body: JSON.stringify({
          type: 'expense',
          amount: amt,
          date: new Date().toLocaleDateString('en-CA'),
          accountId: Number(payAccountId),
          category: payReminder.type === 'rent' ? 'Rent' : payReminder.type === 'emi' ? 'EMI' : 'Bills',
          description: payReminder.title,
        }),
      });
      await customFetch(`/api/reminders/${payReminder.id}/complete`, { method: 'POST', responseType: 'json', body: '{}' });
    },
    onSuccess: () => {
      toast({ title: 'Bill paid & recorded', description: 'Expense logged and reminder marked complete.' });
      setPayReminder(null);
      queryClient.invalidateQueries();
    },
    onError: (err) => toast({ title: 'Could not record bill payment', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' }),
  });

  const pending = reminders.filter((r) => !r.isCompleted).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const completed = reminders.filter((r) => r.isCompleted).sort((a, b) => b.dueDate.localeCompare(a.dueDate));
  const todayLocalStr = new Date().toLocaleDateString('en-CA');

  const handleComplete = (id: number) => {
    completeReminder.mutate(
      { id },
      {
        onSuccess: () => {
          toast({ title: 'Marked as completed' });
          queryClient.invalidateQueries();
        },
        onError: (err) => {
          toast({ title: 'Could not complete reminder', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' });
        },
      },
    );
  };

  const handleDelete = (id: number) => {
    if (!confirm('Delete this reminder?')) return;
    deleteReminder.mutate(
      { id },
      {
        onSuccess: () => {
          toast({ title: 'Reminder deleted' });
          queryClient.invalidateQueries();
        },
        onError: (err) => {
          toast({ title: 'Delete failed', description: getApiErrorMessage(err, 'Could not delete reminder.'), variant: 'destructive' });
        },
      },
    );
  };

  const openPayDialog = (reminder: Reminder) => {
    setPayReminder(reminder);
    setPayAmount(reminder.amount ? String(reminder.amount) : '');
    setPayAccountId(accounts.data?.[0] ? String(accounts.data[0].id) : '');
  };

  return (
    <div className="space-y-8 max-w-4xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-display font-bold tracking-tight">Reminders</h1>
          <p className="text-muted-foreground mt-1">Stay ahead of bills, EMIs, and recurring schedules.</p>
        </div>
        <Button onClick={() => { setEditingReminder(null); setIsFormOpen(true); }}>
          <Plus className="w-4 h-4 mr-2" /> Add Reminder
        </Button>
      </div>

      <div className="space-y-6">
        <div>
          <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
            <Clock className="w-5 h-5 text-primary" /> Upcoming
          </h2>
          {pending.length > 0 ? (
            <div className="grid gap-3">
              {pending.map((reminder) => {
                const isOverdue = reminder.dueDate < todayLocalStr;
                return (
                  <div
                    key={reminder.id}
                    className="glass-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 group border-l-4"
                    style={{ borderLeftColor: isOverdue ? 'hsl(var(--destructive))' : 'hsl(var(--primary))' }}
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <Button
                        variant="outline"
                        size="icon"
                        className="rounded-full w-8 h-8 shrink-0 hover:bg-emerald-500 hover:text-white hover:border-emerald-500"
                        title="Mark completed"
                        onClick={() => handleComplete(reminder.id)}
                      >
                        <CheckCircle2 className="w-4 h-4" />
                      </Button>
                      <div className="min-w-0">
                        <div className="font-medium text-foreground truncate">{reminder.title}</div>
                        <div className="text-sm text-muted-foreground flex flex-wrap items-center gap-2 mt-0.5">
                          <span className={isOverdue ? 'text-destructive font-medium' : ''}>Due: {formatDate(reminder.dueDate)}</span>
                          <span>•</span>
                          <span className="capitalize">{reminder.type}</span>
                          {reminder.recurring && reminder.recurringFrequency && (
                            <>
                              <span>•</span>
                              <span className="capitalize text-xs text-primary">{reminder.recurringFrequency}</span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {reminder.amount && (
                        <div className="font-mono font-medium text-lg mr-2">{formatCurrency(reminder.amount)}</div>
                      )}
                      <Button size="sm" variant="outline" onClick={() => openPayDialog(reminder)}>
                        <Wallet className="w-3.5 h-3.5 mr-1.5" /> Pay &amp; log
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${reminder.title}`}
                        onClick={() => { setEditingReminder(reminder); setIsFormOpen(true); }}
                      >
                        <Edit className="w-4 h-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-muted-foreground hover:text-destructive"
                        aria-label={`Delete ${reminder.title}`}
                        onClick={() => handleDelete(reminder.id)}
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="p-8 text-center glass-card rounded-xl text-muted-foreground">No pending reminders. You&apos;re all caught up!</div>
          )}
        </div>

        {(recurring.data ?? []).length > 0 && (
          <div className="glass-card rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <Repeat2 className="w-4 h-4 text-primary" /> Recurring transaction schedules
                </h2>
                <p className="text-xs text-muted-foreground">Automatic or scheduled repeating transactions.</p>
              </div>
              <Button size="sm" variant="outline" disabled={processRecurring.isPending} onClick={() => processRecurring.mutate()}>
                Process due now
              </Button>
            </div>
            <div className="space-y-2">
              {recurring.data!.map((rule) => (
                <div key={rule.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/40 p-3 text-sm">
                  <div>
                    <p className="font-medium capitalize">{rule.frequency} {rule.entityType} #{rule.entityId}</p>
                    <p className="text-xs text-muted-foreground">
                      Next run: {String(rule.nextRunAt).slice(0, 10)} · {rule.occurrenceCount} run(s) · {rule.status}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {rule.status === 'active' && (
                      <Button size="sm" variant="ghost" onClick={() => skipRecurring.mutate(rule.id)}>Skip next</Button>
                    )}
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" onClick={() => deleteRecurring.mutate(rule.id)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {completed.length > 0 && (
          <div className="opacity-70">
            <h2 className="text-lg font-semibold mb-4 flex items-center gap-2">
              <CheckCircle2 className="w-5 h-5 text-muted-foreground" /> Completed
            </h2>
            <div className="grid gap-2">
              {completed.map((reminder) => (
                <div key={reminder.id} className="bg-muted/30 rounded-xl p-3 flex items-center justify-between gap-3">
                  <div className="line-through">
                    <div className="text-sm font-medium">{reminder.title}</div>
                  </div>
                  <div className="flex items-center gap-3">
                    {reminder.amount && <div className="text-sm font-mono line-through">{formatCurrency(reminder.amount)}</div>}
                    <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => handleDelete(reminder.id)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <Dialog open={isFormOpen} onOpenChange={(open) => { setIsFormOpen(open); if (!open) setEditingReminder(null); }}>
        <DialogContent className="sm:max-w-[425px]">
          <ReminderForm reminder={editingReminder} onClose={() => { setIsFormOpen(false); setEditingReminder(null); }} />
        </DialogContent>
      </Dialog>

      <Dialog open={payReminder !== null} onOpenChange={(open) => { if (!open) setPayReminder(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Record payment · {payReminder?.title}</DialogTitle>
          </DialogHeader>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              payAndComplete.mutate();
            }}
          >
            <div className="space-y-1.5">
              <Label>Paid from account</Label>
              <Select value={payAccountId} onValueChange={setPayAccountId}>
                <SelectTrigger><SelectValue placeholder="Choose account" /></SelectTrigger>
                <SelectContent>
                  {(accounts.data ?? []).map((acc) => (
                    <SelectItem key={acc.id} value={String(acc.id)}>{acc.name} ({acc.currency})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Amount</Label>
              <Input type="number" min="0.01" step="0.01" required value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setPayReminder(null)}>Cancel</Button>
              <Button type="submit" disabled={!payAccountId || !payAmount || payAndComplete.isPending}>Pay &amp; mark complete</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReminderForm({ reminder, onClose }: { reminder: Reminder | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const createReminder = useCreateReminder();
  const updateReminder = useUpdateReminder();

  const [formData, setFormData] = useState({
    title: reminder?.title || '',
    type: (reminder?.type || 'bills') as any,
    amount: reminder?.amount != null ? String(reminder.amount) : '',
    dueDate: reminder?.dueDate || new Date().toLocaleDateString('en-CA'),
    recurringFrequency: reminder?.recurring && reminder.recurringFrequency ? reminder.recurringFrequency : 'none',
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.title || !formData.dueDate) return;

    const data = {
      title: formData.title,
      type: formData.type,
      dueDate: formData.dueDate,
      amount: formData.amount ? parseFloat(formData.amount) : undefined,
      recurring: formData.recurringFrequency !== 'none',
      recurringFrequency: formData.recurringFrequency !== 'none' ? formData.recurringFrequency : undefined,
    };

    if (reminder) {
      updateReminder.mutate(
        { id: reminder.id, data },
        {
          onSuccess: () => {
            toast({ title: 'Reminder updated' });
            queryClient.invalidateQueries();
            onClose();
          },
          onError: (err) => {
            toast({ title: 'Could not update reminder', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' });
          },
        },
      );
    } else {
      createReminder.mutate(
        { data },
        {
          onSuccess: () => {
            toast({ title: 'Reminder added' });
            queryClient.invalidateQueries();
            onClose();
          },
          onError: (err) => {
            toast({ title: 'Could not add reminder', description: getApiErrorMessage(err, 'Try again.'), variant: 'destructive' });
          },
        },
      );
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <DialogHeader className="mb-6">
        <DialogTitle>{reminder ? 'Edit Reminder' : 'Add Reminder'}</DialogTitle>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-2">
          <Label>Title</Label>
          <Input required value={formData.title} onChange={(e) => setFormData((p) => ({ ...p, title: e.target.value }))} placeholder="e.g. Internet Bill" />
        </div>
        <div className="space-y-2">
          <Label>Type</Label>
          <Select value={formData.type} onValueChange={(v) => setFormData((p) => ({ ...p, type: v as any }))}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="bills">Bills</SelectItem>
              <SelectItem value="rent">Rent</SelectItem>
              <SelectItem value="emi">EMI / Loan</SelectItem>
              <SelectItem value="investment">Investment</SelectItem>
              <SelectItem value="custom">Custom</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label>Due Date</Label>
            <DatePicker
              value={formData.dueDate}
              onChange={(val) => setFormData((p) => ({ ...p, dueDate: val }))}
            />
          </div>
          <div className="space-y-2">
            <Label>Amount (Optional)</Label>
            <Input type="number" min="0.01" step="0.01" value={formData.amount} onChange={(e) => setFormData((p) => ({ ...p, amount: e.target.value }))} />
          </div>
        </div>
        <div className="space-y-2">
          <Label>Repeat</Label>
          <Select value={formData.recurringFrequency} onValueChange={(v) => setFormData((p) => ({ ...p, recurringFrequency: v }))}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">One-time</SelectItem>
              <SelectItem value="daily">Daily</SelectItem>
              <SelectItem value="weekly">Weekly</SelectItem>
              <SelectItem value="monthly">Monthly</SelectItem>
              <SelectItem value="yearly">Yearly</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="mt-8 flex justify-end gap-3">
        <Button variant="ghost" type="button" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={createReminder.isPending || updateReminder.isPending}>
          {reminder ? 'Save Changes' : 'Save Reminder'}
        </Button>
      </div>
    </form>
  );
}
