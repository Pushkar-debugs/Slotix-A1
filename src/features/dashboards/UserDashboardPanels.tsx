import React from 'react';
import {
  ArrowUpRight,
  BellRing,
  CalendarClock,
  Car,
  ChevronRight,
  CircleDollarSign,
  Compass,
  CreditCard,
  LifeBuoy,
  Star,
  Timer,
  TrendingUp,
  UserCircle2,
} from 'lucide-react';
import {
  ActionButton,
  EmptyState,
  MetricCard,
  MiniStat,
  PanelCard,
  StatusPill,
  UsageMeter,
} from '../../components/ui/SlotixUI';
import { BookingRecord, PaymentRecord, SupportReport } from '../../types/slotix';
import { formatCurrency, formatCurrencyCompact, formatDateTime, formatRelativeTime } from '../../utils/format';

export interface UserNotification {
  id: number;
  title: string;
  body: string;
  category: string;
  isRead: boolean;
  createdAt: string;
}

type UserQuickSection = 'bookings' | 'vehicles' | 'payments' | 'profile_support';

interface UserDashboardPanelsProps {
  profileName: string;
  vehiclesCount: number;
  bookings: BookingRecord[];
  payments: PaymentRecord[];
  feedback: Array<{ id: number; rating: number; comment: string; createdAt: string; locationName?: string }>;
  reports: SupportReport[];
  notifications: UserNotification[];
  onSelectSection: (section: UserQuickSection) => void;
  onOpenDiscovery: () => void;
}

function greetingForHour(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function monthKey(iso: string): { key: string; label: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return {
    key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
    label: d.toLocaleString('en-IN', { month: 'short' }),
  };
}

export function UserDashboardPanels({
  profileName,
  vehiclesCount,
  bookings,
  payments,
  feedback,
  reports,
  notifications,
  onSelectSection,
  onOpenDiscovery,
}: UserDashboardPanelsProps) {
  const firstName = (profileName || 'there').split(' ')[0];
  const greeting = greetingForHour(new Date().getHours());

  const activeSessions = bookings.filter((b) => b.status === 'active' && b.session).length;
  const upcoming = bookings.filter((b) => b.status === 'confirmed').length;
  const completedBookings = bookings.filter((b) => b.status === 'completed').length;
  const verifiedPayments = payments.filter((p) => p.status === 'verified');
  const totalSpendCents = verifiedPayments.reduce((sum, p) => sum + p.amountCents, 0);
  const pendingPayments = payments.filter((p) => p.status === 'pending').length;
  const openReports = reports.filter((r) => r.status === 'open' || r.status === 'in_review').length;
  const resolvedReports = reports.filter((r) => r.status === 'resolved' || r.status === 'closed').length;
  const averageRating =
    feedback.length > 0
      ? Math.round((feedback.reduce((sum, row) => sum + row.rating, 0) / feedback.length) * 10) / 10
      : null;
  const unreadNotifications = notifications.filter((n) => !n.isRead).length;

  // Bookings created per month for the last six calendar months (real rows only).
  const activity = React.useMemo(() => {
    const buckets: Array<{ key: string; label: string; bookings: number; spendCents: number }> = [];
    const now = new Date();
    for (let offset = 5; offset >= 0; offset -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      buckets.push({
        key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
        label: d.toLocaleString('en-IN', { month: 'short' }),
        bookings: 0,
        spendCents: 0,
      });
    }
    const index = new Map(buckets.map((b) => [b.key, b]));
    for (const booking of bookings) {
      const key = monthKey(booking.createdAt || booking.startTime);
      const bucket = key ? index.get(key.key) : undefined;
      if (bucket) bucket.bookings += 1;
    }
    for (const payment of verifiedPayments) {
      const key = monthKey(payment.createdAt);
      const bucket = key ? index.get(key.key) : undefined;
      if (bucket) bucket.spendCents += payment.amountCents;
    }
    return buckets;
  }, [bookings, verifiedPayments]);

  const spendByFacility = React.useMemo(() => {
    const totals = new Map<string, number>();
    for (const payment of verifiedPayments) {
      totals.set(payment.locationName, (totals.get(payment.locationName) || 0) + payment.amountCents);
    }
    return Array.from(totals.entries())
      .map(([name, cents]) => ({ name, cents }))
      .sort((a, b) => b.cents - a.cents)
      .slice(0, 4);
  }, [verifiedPayments]);

  const recentPayments = React.useMemo(
    () =>
      payments
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 4),
    [payments]
  );

  const latestNotifications = React.useMemo(
    () =>
      notifications
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 3),
    [notifications]
  );

  const activeSession = bookings.find((b) => b.status === 'active' && b.session) || null;

  const quickActions: Array<{
    label: string;
    hint: string;
    icon: React.ComponentType<{ className?: string }>;
    onClick: () => void;
  }> = [
    { label: 'Book parking', hint: 'Reserve a slot now', icon: Compass, onClick: onOpenDiscovery },
    {
      label: 'My bookings',
      hint: `${bookings.length} total · ${upcoming} upcoming`,
      icon: CalendarClock,
      onClick: () => onSelectSection('bookings'),
    },
    {
      label: 'Vehicles',
      hint: 'Manage your garage',
      icon: Car,
      onClick: () => onSelectSection('vehicles'),
    },
    {
      label: 'Payments',
      hint: `${verifiedPayments.length} verified`,
      icon: CreditCard,
      onClick: () => onSelectSection('payments'),
    },
    {
      label: 'Feedback & help',
      hint: openReports > 0 ? `${openReports} open ticket${openReports === 1 ? '' : 's'}` : 'Rate a session',
      icon: LifeBuoy,
      onClick: () => onSelectSection('profile_support'),
    },
  ];

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Personalized welcome */}
      <section className="slotix-hero p-5 sm:p-6 lg:p-7">
        <div className="relative z-10 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="slotix-live-pill">Live account</span>
              <StatusPill>{greeting}</StatusPill>
              {unreadNotifications > 0 && (
                <StatusPill tone="amber">
                  <BellRing className="w-3 h-3" /> {unreadNotifications} unread
                </StatusPill>
              )}
            </div>
            <h2 className="text-2xl sm:text-[28px] font-extrabold leading-tight">
              Welcome back, <span className="slotix-text-gradient">{firstName}</span>
            </h2>
            <p className="max-w-2xl text-xs sm:text-[13px] leading-relaxed text-[#8B9BA3]">
              {activeSession
                ? `You are parked at ${activeSession.locationName} on slot ${activeSession.slotCode}. ${activeSession.plateNumber} is checked in — extend or close the session below.`
                : upcoming > 0
                  ? `You have ${upcoming} confirmed reservation${upcoming === 1 ? '' : 's'} ready for gate entry. Your parking history and spending stay in sync across devices.`
                  : 'Discover nearby facilities, reserve a slot in seconds and manage every session, vehicle and payment from one workspace.'}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <ActionButton onClick={onOpenDiscovery}>
                <Compass className="w-3.5 h-3.5" /> Find parking
              </ActionButton>
              <ActionButton variant="secondary" onClick={() => onSelectSection('bookings')}>
                <CalendarClock className="w-3.5 h-3.5" /> Bookings &amp; history
              </ActionButton>
              {activeSession && (
                <ActionButton variant="secondary" onClick={() => onSelectSection('payments')}>
                  <CreditCard className="w-3.5 h-3.5" /> Payments
                </ActionButton>
              )}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 lg:w-[300px]">
            <MiniStat label="Sessions" value={activeSessions} tone="emerald" hint="live now" />
            <MiniStat label="Upcoming" value={upcoming} tone="accent" hint="confirmed" />
            <MiniStat label="Bookings" value={bookings.length} hint="all time" />
          </div>
        </div>
      </section>

      {/* KPI row */}
      <div className="slotix-stagger grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <MetricCard
          label="Active sessions"
          icon={Timer}
          numericValue={activeSessions}
          accent="emerald"
          sublabel={activeSessions > 0 ? 'Vehicle currently on site' : 'No vehicle on site right now'}
        />
        <MetricCard
          label="Upcoming reservations"
          icon={CalendarClock}
          numericValue={upcoming}
          accent="cyan"
          sublabel={`${completedBookings} completed session${completedBookings === 1 ? '' : 's'}`}
        />
        <MetricCard
          label="Registered vehicles"
          icon={Car}
          numericValue={vehiclesCount}
          accent="violet"
          sublabel={`${bookings.length} lifetime booking${bookings.length === 1 ? '' : 's'}`}
        />
        <MetricCard
          label="Verified spend"
          icon={CircleDollarSign}
          numericValue={totalSpendCents / 100}
          formatValue={(n) => formatCurrency(Math.round(n * 100))}
          accent="turquoise"
          sublabel={`${verifiedPayments.length} verified payment${verifiedPayments.length === 1 ? '' : 's'}${pendingPayments > 0 ? ` · ${pendingPayments} pending` : ''}`}
        />
      </div>

      {/* Activity & spend */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard
          className="lg:col-span-2"
          title="Parking activity"
          subtitle="Bookings created over the last six months"
          icon={TrendingUp}
        >
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              <MiniStat label="This month" value={activity[activity.length - 1]?.bookings ?? 0} tone="accent" />
              <MiniStat
                label="Peak month"
                value={Math.max(...activity.map((a) => a.bookings), 0)}
                hint="bookings"
              />
              <MiniStat
                label="6-month spend"
                value={formatCurrencyCompact(activity.reduce((sum, a) => sum + a.spendCents, 0))}
                tone="emerald"
              />
            </div>

            <div className="slotix-chart-frame">
              <div className="flex h-40 items-end gap-2 px-3 pb-3 pt-4 sm:gap-4">
                {activity.map((month) => {
                  const max = Math.max(...activity.map((a) => a.bookings), 1);
                  const height = Math.max(6, Math.round((month.bookings / max) * 100));
                  return (
                    <div key={month.key} className="group flex min-w-0 flex-1 flex-col items-center gap-2">
                      <span className="font-mono text-[10px] text-[#5C6D75] tabular-nums group-hover:text-[#1CD4C6]">
                        {month.bookings}
                      </span>
                      <div className="flex w-full flex-1 items-end">
                        <div
                          className="w-full rounded-t-md bg-[linear-gradient(180deg,rgba(28,212,198,0.85),rgba(28,212,198,0.16))] transition-all duration-500 ease-out group-hover:brightness-125"
                          style={{ height: `${height}%` }}
                          title={`${month.bookings} booking${month.bookings === 1 ? '' : 's'} · ${formatCurrency(month.spendCents)}`}
                        />
                      </div>
                      <span className="text-[10px] uppercase tracking-wide text-[#5C6D75]">
                        {month.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </PanelCard>

        <PanelCard
          title="Spend by facility"
          subtitle="Verified payments only"
          icon={CircleDollarSign}
          action={
            <button
              type="button"
              onClick={() => onSelectSection('payments')}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
            >
              All payments <ChevronRight className="w-3 h-3" />
            </button>
          }
        >
          {spendByFacility.length === 0 ? (
            <EmptyState
              icon={CreditCard}
              title="No verified payments yet"
              message="Completed payments will be grouped per facility here."
            />
          ) : (
            <div className="space-y-3.5">
              {spendByFacility.map((row) => (
                <UsageMeter
                  key={row.name}
                  label={row.name}
                  value={row.cents}
                  total={spendByFacility[0].cents}
                  hint={formatCurrency(row.cents)}
                />
              ))}
              <div className="flex items-center justify-between border-t border-[#222A2E] pt-3 text-[11px]">
                <span className="text-[#8B9BA3]">Total verified</span>
                <span className="font-mono font-bold text-[#F2F6F8] tabular-nums">
                  {formatCurrency(totalSpendCents)}
                </span>
              </div>
            </div>
          )}
        </PanelCard>
      </div>

      {/* Quick actions + feedback */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard className="lg:col-span-2" title="Quick actions" subtitle="Everything one tap away">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {quickActions.map((action) => {
              const Icon = action.icon;
              return (
                <button
                  key={action.label}
                  type="button"
                  onClick={action.onClick}
                  className="slotix-quick cursor-pointer"
                >
                  <span className="flex items-center justify-between">
                    <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#1CD4C6]/20 bg-[#1CD4C6]/10 text-[#1CD4C6]">
                      <Icon className="w-4 h-4" />
                    </span>
                    <ArrowUpRight className="w-3.5 h-3.5 text-[#4E5E66]" />
                  </span>
                  <span className="mt-1 text-xs font-semibold text-[#F2F6F8]">{action.label}</span>
                  <span className="text-[10.5px] text-[#5C6D75]">{action.hint}</span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 rounded-xl border border-[#222A2E] bg-[#15181A]/70 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="flex items-center gap-2 text-[11px] font-semibold text-[#B7C4C9]">
                <BellRing className="w-3.5 h-3.5 text-[#1CD4C6]" /> Latest notifications
              </span>
              <button
                type="button"
                onClick={() => onSelectSection('profile_support')}
                className="text-[10.5px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
              >
                View all
              </button>
            </div>
            {latestNotifications.length === 0 ? (
              <p className="text-[11px] text-[#5C6D75]">
                No notifications yet — booking and overstay alerts appear here.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {latestNotifications.map((n) => (
                  <li key={n.id} className="flex items-start gap-2 text-[11px]">
                    <span
                      className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                        n.isRead ? 'bg-[#3A4044]' : 'bg-[#1CD4C6]'
                      }`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className={`block truncate ${n.isRead ? 'text-[#8B9BA3]' : 'text-[#DCE6E9] font-medium'}`}>
                        {n.title}
                      </span>
                      <span className="block truncate text-[10px] text-[#5C6D75]">
                        {formatRelativeTime(n.createdAt)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </PanelCard>

        <PanelCard
          title="Feedback & support"
          subtitle="Your voice shapes every facility"
          icon={Star}
          action={
            <button
              type="button"
              onClick={() => onSelectSection('profile_support')}
              className="text-[11px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
            >
              Open
            </button>
          }
        >
          <div className="space-y-3">
            <div className="flex items-center gap-3 rounded-xl border border-[#222A2E] bg-[#162228]/70 p-3">
              <div className="font-mono text-2xl font-bold text-amber-300 tabular-nums">
                {averageRating !== null ? averageRating.toFixed(1) : '—'}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-0.5 text-amber-300">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Star
                      key={n}
                      className={`w-3 h-3 ${averageRating !== null && n <= Math.round(averageRating) ? 'fill-current' : 'text-[#4A5054]'}`}
                    />
                  ))}
                </div>
                <p className="text-[10.5px] text-[#5C6D75]">
                  {feedback.length} review{feedback.length === 1 ? '' : 's'} submitted
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <MiniStat label="Open tickets" value={openReports} tone={openReports > 0 ? 'amber' : 'default'} />
              <MiniStat label="Resolved" value={resolvedReports} tone="emerald" />
            </div>

            {feedback.length > 0 ? (
              <div className="space-y-2">
                {feedback
                  .slice()
                  .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                  .slice(0, 2)
                  .map((row) => (
                    <div key={row.id} className="rounded-lg border border-[#222A2E] bg-[#15181A]/70 p-2.5">
                      <div className="flex items-center justify-between gap-2 text-[10.5px]">
                        <span className="text-amber-300">{'★'.repeat(row.rating)}</span>
                        <span className="text-[#5C6D75]">{formatDateTime(row.createdAt)}</span>
                      </div>
                      {row.locationName && (
                        <div className="truncate text-[10px] text-[#5C6D75]">{row.locationName}</div>
                      )}
                      {row.comment && (
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-[#B7C4C9]">{row.comment}</p>
                      )}
                    </div>
                  ))}
              </div>
            ) : (
              <EmptyState
                icon={UserCircle2}
                title="No feedback yet"
                message="Rate a completed session from Profile & Support."
                action={
                  <ActionButton size="sm" variant="secondary" onClick={() => onSelectSection('profile_support')}>
                    Rate a session
                  </ActionButton>
                }
              />
            )}
          </div>
        </PanelCard>
      </div>

      {/* Recent transactions */}
      <PanelCard
        title="Recent transactions"
        subtitle="Latest payment attempts across facilities"
        icon={CreditCard}
        action={
          <button
            type="button"
            onClick={() => onSelectSection('payments')}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
          >
            Open ledger <ChevronRight className="w-3 h-3" />
          </button>
        }
      >
        {recentPayments.length === 0 ? (
          <EmptyState
            icon={CreditCard}
            title="No transactions yet"
            message="Payments appear here as soon as you complete a booking."
          />
        ) : (
          <ul className="divide-y divide-[#222A2E]/80">
            {recentPayments.map((payment) => (
              <li key={payment.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-[#DCE6E9]">{payment.locationName}</div>
                  <div className="font-mono text-[10.5px] text-[#5C6D75]">
                    {payment.bookingRef} · {formatDateTime(payment.createdAt)}
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <StatusPill
                    tone={
                      payment.status === 'verified'
                        ? 'emerald'
                        : payment.status === 'failed'
                          ? 'rose'
                          : payment.status === 'pending'
                            ? 'amber'
                            : 'neutral'
                    }
                  >
                    {payment.status.replace('_', ' ')}
                  </StatusPill>
                  <span className="font-mono text-xs font-bold text-[#F2F6F8] tabular-nums">
                    {formatCurrency(payment.amountCents, payment.currency)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </PanelCard>
    </div>
  );
}
