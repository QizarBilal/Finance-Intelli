import { ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { motion } from 'framer-motion';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useGetMe } from '@workspace/api-client-react';
import { customFetch } from '@workspace/api-client-react/custom-fetch';
import { Bell, CheckCheck, Plus, Search, Sparkles, Zap } from 'lucide-react';
import Sidebar from './Sidebar';
import MobileNav from './MobileNav';
import GlobalCommand from './GlobalCommand';
import { applyTheme, resolveTheme } from '@/lib/themes';

interface ShellProps {
  children: ReactNode;
}

const ROUTE_TITLES: Record<string, string> = {
  '/command': 'Today',
  '/transactions': 'Transactions',
  '/accounts': 'Accounts',
  '/budgets': 'Budgets',
  '/giving': 'Giving',
  '/goals': 'Goals',
  '/notifications': 'Notifications',
  '/plan': 'Forecast & Imports',
  '/reminders': 'Bills & Reminders',
  '/calendar': 'Money Calendar',
  '/dashboard': 'Executive Dashboard',
  '/wealth': 'Financial Health',
  '/analytics': 'Analytics',
  '/reports': 'Reports',
  '/insights': 'Smart Insights',
  '/organize': 'Tax & Receipts',
  '/studio': 'Experience Studio',
  '/billing': 'Plans & Billing',
  '/settings': 'Settings',
};

type Notice = {
  id: number;
  title: string;
  message: string;
  href?: string;
  readAt?: string | null;
  createdAt: string;
};

export default function Shell({ children }: ShellProps) {
  const [location, navigate] = useLocation();
  const queryClient = useQueryClient();
  const { data: profile } = useGetMe();
  const [bellOpen, setBellOpen] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    applyTheme(resolveTheme(profile?.theme));
  }, [profile?.theme]);

  useEffect(() => {
    if (!bellOpen) return;
    const onDown = (e: MouseEvent) => {
      if (bellRef.current && !bellRef.current.contains(e.target as Node)) setBellOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setBellOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [bellOpen]);

  const notificationsQuery = useQuery({
    queryKey: ['notifications'],
    queryFn: () =>
      customFetch<{ items: Notice[]; unreadCount?: number }>('/api/notifications', {
        responseType: 'json',
      }),
    staleTime: 20_000,
    refetchInterval: 60_000,
  });

  const markRead = useMutation({
    mutationFn: (id: number) =>
      customFetch(`/api/notifications/${id}/read`, { method: 'PATCH', responseType: 'json' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const markAllRead = useMutation({
    mutationFn: () => customFetch('/api/notifications/read-all', { method: 'POST', responseType: 'json' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
  });

  const notices = notificationsQuery.data?.items ?? [];
  const unreadCount =
    notificationsQuery.data?.unreadCount ?? notices.filter((n) => !n.readAt).length;

  const pageTitle = ROUTE_TITLES[location] ?? 'Finance Intelli';
  const planName = ((profile as any)?.plan as string | undefined) ?? 'starter';

  const openCommandPalette = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  };

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <a
        href="#main-content"
        className="fixed left-3 top-3 z-[100] -translate-y-20 rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground transition-transform focus:translate-y-0"
      >
        Skip to content
      </a>
      <Sidebar />
      <GlobalCommand />

      <main id="main-content" tabIndex={-1} className="flex-1 flex flex-col min-w-0 md:pl-64 relative overflow-x-hidden">
        {/* Sticky Top Workspace Bar */}
        <header className="sticky top-0 z-40 h-14 border-b border-border/40 bg-background/80 backdrop-blur-xl px-5 md:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <Link href="/command" className="md:hidden w-7 h-7 rounded-lg bg-primary flex items-center justify-center shrink-0">
              <Zap className="w-3.5 h-3.5 text-white" strokeWidth={2.5} />
            </Link>
            <span className="text-sm font-display font-semibold tracking-tight truncate">{pageTitle}</span>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            <button
              type="button"
              onClick={openCommandPalette}
              className="hidden sm:inline-flex items-center gap-2 h-8 px-3 rounded-lg border border-border/60 bg-card/60 text-xs text-muted-foreground hover:text-foreground hover:border-border transition-colors"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Quick jump</span>
              <kbd className="ml-1 rounded bg-muted px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                Ctrl+K
              </kbd>
            </button>

            <Link
              href="/billing"
              className="hidden lg:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-primary/25 bg-primary/10 text-[11px] font-semibold text-primary capitalize hover:bg-primary/15 transition-colors"
            >
              <Sparkles className="w-3 h-3" />
              {planName}
            </Link>

            <Link
              href="/transactions"
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-xs font-semibold shadow-sm shadow-primary/20 hover:bg-primary/90 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Add entry</span>
            </Link>

            {/* Live Notification Bell Popover */}
            <div className="relative" ref={bellRef}>
              <button
                type="button"
                aria-label="Notifications"
                aria-expanded={bellOpen}
                onClick={() => setBellOpen((prev) => !prev)}
                className="relative inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border/60 bg-card/70 text-muted-foreground hover:text-foreground hover:border-border transition-colors"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold text-primary-foreground">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-2xl border border-border/70 bg-popover/95 backdrop-blur-xl shadow-2xl p-3 z-50">
                  <div className="flex items-center justify-between px-2 py-1.5 border-b border-border/50 mb-2">
                    <div>
                      <p className="text-xs font-semibold">Alerts &amp; Activity</p>
                      <p className="text-[11px] text-muted-foreground">{unreadCount} unread</p>
                    </div>
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={() => markAllRead.mutate()}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                      >
                        <CheckCheck className="w-3 h-3" /> Mark all read
                      </button>
                    )}
                  </div>

                  <div className="max-h-72 overflow-y-auto space-y-1">
                    {notices.slice(0, 6).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={async () => {
                          setBellOpen(false);
                          if (!item.readAt) await markRead.mutateAsync(item.id);
                          navigate(item.href?.startsWith('/') ? item.href : '/notifications');
                        }}
                        className={`w-full text-left rounded-xl px-3 py-2.5 transition-colors flex items-start gap-2.5 ${
                          item.readAt ? 'hover:bg-muted/50 opacity-75' : 'bg-primary/5 hover:bg-primary/10'
                        }`}
                      >
                        <span className={`mt-1.5 h-2 w-2 rounded-full shrink-0 ${item.readAt ? 'bg-muted' : 'bg-primary'}`} />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold truncate">{item.title}</p>
                          <p className="text-[11px] text-muted-foreground line-clamp-2 mt-0.5">{item.message}</p>
                        </div>
                      </button>
                    ))}
                    {!notices.length && (
                      <p className="py-6 text-center text-xs text-muted-foreground">No notifications yet.</p>
                    )}
                  </div>

                  <div className="pt-2 mt-2 border-t border-border/50 flex justify-between items-center px-2">
                    <Link
                      href="/notifications"
                      onClick={() => setBellOpen(false)}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      View all notifications
                    </Link>
                    <Link
                      href="/settings"
                      onClick={() => setBellOpen(false)}
                      className="text-[11px] text-muted-foreground hover:text-foreground"
                    >
                      Alert preferences
                    </Link>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Subtle ambient gradient top-right */}
        <div className="pointer-events-none fixed top-0 right-0 w-[600px] h-[600px] translate-x-1/3 -translate-y-1/3 bg-primary/[0.04] rounded-full blur-[120px]" />
        <div className="pointer-events-none fixed bottom-0 left-64 w-[400px] h-[400px] translate-y-1/3 bg-primary/[0.025] rounded-full blur-[100px]" />

        <div className="flex-1 overflow-y-auto relative z-10 p-5 md:p-8 lg:p-10 pb-24 md:pb-10">
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, ease: 'easeOut' }}
            className="mx-auto max-w-6xl w-full"
          >
            {children}
          </motion.div>
        </div>
      </main>

      <MobileNav />
    </div>
  );
}
