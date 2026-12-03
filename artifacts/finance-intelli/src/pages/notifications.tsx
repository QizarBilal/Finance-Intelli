import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { Bell, CheckCheck, ChevronRight, Loader2, Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { useToast } from '@/hooks/use-toast';

type Notice = { id: number; title: string; message: string; href?: string; readAt?: string | null; createdAt: string };

export default function Notifications() {
  const client = useQueryClient();
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const query = useQuery({
    queryKey: ['notifications'],
    queryFn: () => customFetch<{ items: Notice[]; unreadCount?: number }>('/api/notifications', { responseType: 'json' }),
  });

  const refresh = () => {
    client.invalidateQueries({ queryKey: ['notifications'] });
    client.invalidateQueries({ queryKey: ['command-center'] });
  };

  const readAll = useMutation({
    mutationFn: () => customFetch('/api/notifications/read-all', { method: 'POST', responseType: 'json' }),
    onSuccess: refresh,
  });

  const readOne = useMutation({
    mutationFn: (id: number) => customFetch(`/api/notifications/${id}/read`, { method: 'PATCH', responseType: 'json' }),
    onSuccess: refresh,
  });

  const deleteOne = useMutation({
    mutationFn: (id: number) => customFetch(`/api/notifications/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
  });

  const clearRead = useMutation({
    mutationFn: () => customFetch('/api/notifications', { method: 'DELETE', responseType: 'json' }),
    onSuccess: () => {
      refresh();
      toast({ title: 'Cleared read notifications' });
    },
  });

  const sendTest = useMutation({
    mutationFn: () => customFetch('/api/notifications/test', { method: 'POST', responseType: 'json' }),
    onSuccess: () => {
      refresh();
      toast({ title: 'Test notification sent' });
    },
  });

  const items = query.data?.items ?? [];
  const unread = items.filter((item) => !item.readAt).length;
  const readCount = items.length - unread;
  const visible = filter === 'unread' ? items.filter((item) => !item.readAt) : items;

  return (
    <div className="mx-auto max-w-4xl space-y-7 pb-10">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <Bell className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-3xl font-display font-bold tracking-tight">Notifications</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Budget threshold alerts, low-balance warnings, import summaries, and security updates.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={sendTest.isPending} onClick={() => sendTest.mutate()}>
            {sendTest.isPending ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-2 h-3.5 w-3.5" />}
            Send test
          </Button>
          <Button variant="outline" size="sm" disabled={!unread || readAll.isPending} onClick={() => readAll.mutate()}>
            {readAll.isPending ? <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="mr-2 h-3.5 w-3.5" />}
            Mark all read
          </Button>
          <Button variant="ghost" size="sm" disabled={!readCount || clearRead.isPending} onClick={() => clearRead.mutate()}>
            <Trash2 className="mr-2 h-3.5 w-3.5" />
            Clear read
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card/60 px-5 py-4">
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">Unread</span>
          <span className="rounded-full bg-primary/10 px-3 py-1 text-sm font-semibold text-primary">{unread}</span>
        </div>
        <div className="flex gap-1.5">
          <Button size="sm" variant={filter === 'all' ? 'default' : 'outline'} onClick={() => setFilter('all')}>
            All ({items.length})
          </Button>
          <Button size="sm" variant={filter === 'unread' ? 'default' : 'outline'} onClick={() => setFilter('unread')}>
            Unread ({unread})
          </Button>
        </div>
      </div>

      {query.isLoading ? (
        <div className="py-16 text-center text-sm text-muted-foreground">Loading your notifications…</div>
      ) : visible.length ? (
        <div className="space-y-3">
          {visible.map((item) => (
            <div
              key={item.id}
              className={`glass-card group flex w-full items-start gap-3 rounded-2xl border p-5 transition hover:border-primary/30 hover:bg-card ${!item.readAt ? 'border-primary/25' : 'border-border/40'}`}
            >
              <button
                type="button"
                onClick={async () => {
                  if (!item.readAt) await readOne.mutateAsync(item.id);
                  const href = item.href?.startsWith('/') ? item.href : '/command';
                  navigate(href);
                }}
                className="flex min-w-0 flex-1 items-start gap-4 text-left"
              >
                <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${item.readAt ? 'bg-muted' : 'bg-primary'}`} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-3">
                    <span className="font-semibold">{item.title}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5" />
                  </span>
                  <span className="mt-1 block text-sm leading-6 text-muted-foreground">{item.message}</span>
                  <span className="mt-3 block text-xs text-muted-foreground/70">{new Date(item.createdAt).toLocaleString()}</span>
                </span>
              </button>
              <Button
                size="icon"
                variant="ghost"
                className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                aria-label="Delete notification"
                onClick={() => deleteOne.mutate(item.id)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <div className="glass-card rounded-3xl px-6 py-16 text-center">
          <Bell className="mx-auto h-9 w-9 text-muted-foreground/40" />
          <h2 className="mt-4 font-semibold">You&apos;re all caught up</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            New budget alerts, import summaries, and account updates will appear here.
          </p>
        </div>
      )}
    </div>
  );
}
