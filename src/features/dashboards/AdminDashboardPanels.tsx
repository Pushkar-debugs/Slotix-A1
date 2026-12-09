import React from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  ChevronRight,
  CircleDollarSign,
  CreditCard,
  Database,
  Grid3X3,
  MessageSquare,
  Server,
  ShieldCheck,
  Star,
  UserCog,
  Users,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ActionButton,
  ChartTooltip,
  EmptyState,
  MetricCard,
  MiniStat,
  PanelCard,
  StatusPill,
  UsageMeter,
  chartAxisProps,
} from '../../components/ui/SlotixUI';
import { AuditLogEntry, PaymentRecord, SupportReport } from '../../types/slotix';
import {
  formatCurrency,
  formatCurrencyCompact,
  formatRelativeTime,
  formatDateTime,
} from '../../utils/format';

export interface AdminKpis {
  totalUsers: number;
  normalUsers: number;
  parkingManagers: number;
  admins: number;
  totalLocations: number;
  activeLocations: number;
  totalSlots: number;
  availableSlots: number;
  activeSessions: number;
  totalBookings: number;
  verifiedRevenueCents: number;
  refundedCents: number;
  openSupportReports: number;
  pendingCctvAlerts: number;
}

export interface AdminFacilityPerformance {
  id: number;
  code: string;
  name: string;
  status: string;
  totalSlots: number;
  availableSlots: number;
  occupiedSlots: number;
  bookingsCount: number;
  revenueDollars: number;
}

export interface AdminIntegrationHealth {
  databaseConnected: boolean;
  googleMapsConfigured: boolean;
  localAnprWorkerRunning?: boolean;
  paymentSigningConfigured?: boolean;
  qrSigningConfigured?: boolean;
  razorpayConfigured?: boolean;
  razorpayMode?: string;
  razorpayWebhookConfigured?: boolean;
}

export interface AdminFinanceSnapshot {
  verifiedGrossCents: number;
  refundedCents: number;
  pendingCents: number;
  totalTransactions: number;
}

interface AdminDashboardPanelsProps {
  kpis: AdminKpis;
  facilityPerformance: AdminFacilityPerformance[];
  integrationHealth?: AdminIntegrationHealth;
  auditLogs: AuditLogEntry[];
  supportReports: SupportReport[];
  feedback: Array<{ id: number; rating: number; createdAt: string; locationName?: string }>;
  finance: AdminFinanceSnapshot;
  transactions: PaymentRecord[];
  onSelectSection: (
    section: 'users' | 'managers' | 'infrastructure' | 'finance' | 'support' | 'system' | 'security'
  ) => void;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function humanizeAction(action: string): string {
  const text = action.replace(/_/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function AdminDashboardPanels({
  kpis,
  facilityPerformance,
  integrationHealth,
  auditLogs,
  supportReports,
  feedback,
  finance,
  transactions,
  onSelectSection,
}: AdminDashboardPanelsProps) {
  const utilizationPercent =
    kpis.totalSlots > 0
      ? Math.round(((kpis.totalSlots - kpis.availableSlots) / kpis.totalSlots) * 100)
      : 0;

  const revenueSeries = React.useMemo(() => {
    const days: Array<{ key: string; label: string; Revenue: number; Payments: number }> = [];
    const today = new Date();
    for (let offset = 13; offset >= 0; offset -= 1) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
      days.push({
        key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
        label: d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
        Revenue: 0,
        Payments: 0,
      });
    }
    const index = new Map(days.map((day) => [day.key, day]));
    for (const payment of transactions) {
      if (payment.status !== 'verified') continue;
      const d = new Date(payment.createdAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const bucket = index.get(key);
      if (!bucket) continue;
      bucket.Revenue += Math.round(payment.amountCents / 100);
      bucket.Payments += 1;
    }
    return days;
  }, [transactions]);

  const netSettledCents = Math.max(0, finance.verifiedGrossCents - finance.refundedCents);

  const openReports = supportReports.filter(
    (report) => report.status === 'open' || report.status === 'in_review'
  ).length;
  const resolvedReports = supportReports.filter(
    (report) => report.status === 'resolved' || report.status === 'closed'
  ).length;
  const averageRating =
    feedback.length > 0
      ? Math.round((feedback.reduce((sum, row) => sum + row.rating, 0) / feedback.length) * 10) / 10
      : null;

  const auditLast24h = React.useMemo(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return auditLogs.filter((log) => new Date(log.createdAt).getTime() >= cutoff);
  }, [auditLogs]);

  const recentAudit = React.useMemo(
    () =>
      auditLogs
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 6),
    [auditLogs]
  );

  const facilityRows = React.useMemo(
    () =>
      facilityPerformance
        .slice()
        .sort((a, b) => b.occupiedSlots - a.occupiedSlots)
        .slice(0, 6),
    [facilityPerformance]
  );

  const integrations: Array<{ label: string; state: 'ok' | 'warn' | 'bad'; detail: string }> = [
    {
      label: 'Database',
      state: integrationHealth?.databaseConnected ? 'ok' : 'bad',
      detail: integrationHealth?.databaseConnected ? 'Connected' : 'Offline',
    },
    {
      label: 'Razorpay',
      state: integrationHealth?.razorpayConfigured ? 'ok' : 'warn',
      detail: integrationHealth?.razorpayConfigured
        ? integrationHealth.razorpayMode === 'live'
          ? 'Live keys'
          : 'Test mode ready'
        : 'Keys missing',
    },
    {
      label: 'QR signing',
      state: integrationHealth?.qrSigningConfigured ? 'ok' : 'warn',
      detail: integrationHealth?.qrSigningConfigured ? 'Secret configured' : 'Secret missing',
    },
    {
      label: 'Google Maps',
      state: integrationHealth?.googleMapsConfigured ? 'ok' : 'warn',
      detail: integrationHealth?.googleMapsConfigured ? 'Key configured' : 'Key missing',
    },
    {
      label: 'Local ANPR worker',
      state: integrationHealth?.localAnprWorkerRunning ? 'ok' : 'warn',
      detail: integrationHealth?.localAnprWorkerRunning
        ? 'Running · fast-alpr + OpenCV'
        : 'Not running (starts with the server)',
    },
  ];

  const quickActions: Array<{
    label: string;
    hint: string;
    icon: React.ComponentType<{ className?: string }>;
    onClick: () => void;
  }> = [
    {
      label: 'User management',
      hint: `${kpis.totalUsers} accounts`,
      icon: Users,
      onClick: () => onSelectSection('users'),
    },
    {
      label: 'Parking managers',
      hint: plural(kpis.parkingManagers, 'manager', 'managers'),
      icon: UserCog,
      onClick: () => onSelectSection('managers'),
    },
    {
      label: 'Infrastructure',
      hint: `${kpis.activeLocations} active facilities`,
      icon: Building2,
      onClick: () => onSelectSection('infrastructure'),
    },
    {
      label: 'Financial management',
      hint: formatCurrency(netSettledCents),
      icon: CreditCard,
      onClick: () => onSelectSection('finance'),
    },
    {
      label: 'Security & audit',
      hint: `${auditLast24h.length} events / 24h`,
      icon: ShieldCheck,
      onClick: () => onSelectSection('security'),
    },
    {
      label: 'Notifications & backups',
      hint: 'System controls',
      icon: Database,
      onClick: () => onSelectSection('system'),
    },
  ];

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Hero */}
      <section className="slotix-hero p-5 sm:p-6 lg:p-7">
        <div className="relative z-10 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="slotix-live-pill">Platform online</span>
              <StatusPill tone={kpis.pendingCctvAlerts > 0 || kpis.openSupportReports > 0 ? 'amber' : 'emerald'}>
                {kpis.openSupportReports + kpis.pendingCctvAlerts} items need attention
              </StatusPill>
              <StatusPill>{kpis.activeLocations}/{kpis.totalLocations} facilities active</StatusPill>
            </div>
            <h2 className="text-2xl sm:text-[28px] font-extrabold leading-tight">
              Platform command <span className="slotix-text-gradient">centre</span>
            </h2>
            <p className="max-w-2xl text-xs sm:text-[13px] leading-relaxed text-[#8B9BA3]">
              {kpis.totalLocations} facilities and {kpis.totalSlots} slots serving {kpis.totalUsers}{' '}
              accounts. {kpis.activeSessions} vehicles are parked right now, {formatCurrency(kpis.verifiedRevenueCents)}{' '}
              has been verified and {kpis.pendingCctvAlerts} ANPR event
              {kpis.pendingCctvAlerts === 1 ? '' : 's'} await review.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <ActionButton onClick={() => onSelectSection('infrastructure')}>
                <Building2 className="w-3.5 h-3.5" /> Manage facilities
              </ActionButton>
              <ActionButton variant="secondary" onClick={() => onSelectSection('support')}>
                <MessageSquare className="w-3.5 h-3.5" /> Customer reports
              </ActionButton>
              <ActionButton variant="secondary" onClick={() => onSelectSection('security')}>
                <ShieldCheck className="w-3.5 h-3.5" /> Audit trail
              </ActionButton>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 lg:w-[270px]">
            <MiniStat
              label="Accounts"
              value={kpis.totalUsers}
              hint={plural(kpis.admins, 'admin', 'admins')}
            />
            <MiniStat label="Facilities" value={kpis.totalLocations} tone="accent" hint={`${kpis.activeLocations} active`} />
            <MiniStat label="Utilisation" value={`${utilizationPercent}%`} tone="emerald" hint={`${kpis.availableSlots} free slots`} />
            <MiniStat label="Bookings" value={kpis.totalBookings} hint="lifetime" />
          </div>
        </div>
      </section>

      {/* KPI grid */}
      <div className="slotix-stagger grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <MetricCard
          label="Total accounts"
          icon={Users}
          numericValue={kpis.totalUsers}
          accent="cyan"
          sublabel={`${plural(kpis.normalUsers, 'customer', 'customers')} · ${plural(kpis.parkingManagers, 'manager', 'managers')} · ${plural(kpis.admins, 'admin', 'admins')}`}
        />
        <MetricCard
          label="Parking slots"
          icon={Grid3X3}
          numericValue={kpis.totalSlots}
          accent="turquoise"
          sublabel={`${kpis.availableSlots} available · ${utilizationPercent}% engaged`}
          footer={
            <div className="slotix-meter">
              <span style={{ width: `${utilizationPercent}%` }} />
            </div>
          }
        />
        <MetricCard
          label="Verified revenue"
          icon={CircleDollarSign}
          numericValue={kpis.verifiedRevenueCents / 100}
          formatValue={(n) => formatCurrency(Math.round(n * 100))}
          accent="emerald"
          sublabel={`${formatCurrency(kpis.refundedCents)} refunded · ${kpis.totalBookings} bookings`}
        />
        <MetricCard
          label="Operational workload"
          icon={AlertTriangle}
          numericValue={kpis.openSupportReports + kpis.pendingCctvAlerts}
          accent={kpis.openSupportReports + kpis.pendingCctvAlerts > 0 ? 'amber' : 'emerald'}
          sublabel={`${kpis.openSupportReports} open reports · ${kpis.pendingCctvAlerts} CCTV reviews`}
        />
      </div>

      {/* Revenue trend + health */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard
          className="lg:col-span-2"
          title="Revenue & settlement trend"
          subtitle="Verified payments per day · last 14 days"
          icon={Activity}
          action={
            <StatusPill tone="emerald">{formatCurrency(netSettledCents)} net settled</StatusPill>
          }
        >
          <div className="mb-3 grid grid-cols-3 gap-2">
            <MiniStat label="Gross verified" value={formatCurrency(finance.verifiedGrossCents)} tone="emerald" />
            <MiniStat label="Refunded" value={formatCurrency(finance.refundedCents)} tone="amber" />
            <MiniStat label="Transactions" value={finance.totalTransactions} hint={`${formatCurrency(finance.pendingCents)} pending`} />
          </div>
          <div className="slotix-chart-frame h-[230px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueSeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="adminRevenue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#34d399" stopOpacity={0.42} />
                    <stop offset="100%" stopColor="#34d399" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#202427" vertical={false} />
                <XAxis dataKey="label" {...chartAxisProps} interval="preserveStartEnd" />
                <YAxis
                  {...chartAxisProps}
                  width={56}
                  tickFormatter={(value: number) => formatCurrencyCompact(value * 100)}
                />
                <Tooltip
                  content={
                    <ChartTooltip
                      valueFormatter={(value, name) =>
                        name === 'Revenue' ? formatCurrency(Math.round(value * 100)) : `${value} payments`
                      }
                    />
                  }
                />
                <Area
                  type="monotone"
                  dataKey="Revenue"
                  stroke="#34d399"
                  strokeWidth={2}
                  fill="url(#adminRevenue)"
                  animationDuration={700}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </PanelCard>

        <PanelCard
          title="System health"
          subtitle="Live integration readiness"
          icon={Server}
          action={<StatusPill tone={integrations.every((i) => i.state === 'ok') ? 'emerald' : 'amber'}>Runtime</StatusPill>}
        >
          <ul className="space-y-2.5">
            {integrations.map((item) => (
              <li
                key={item.label}
                className="flex items-center justify-between gap-2 rounded-lg border border-[#222A2E] bg-[#162228]/70 px-2.5 py-2"
              >
                <div className="min-w-0">
                  <div className="truncate text-[11px] font-medium text-[#DCE6E9]">{item.label}</div>
                  <div className="truncate text-[10px] text-[#5C6D75]">{item.detail}</div>
                </div>
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    item.state === 'ok'
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                      : item.state === 'warn'
                        ? 'bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.7)]'
                        : 'bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.7)]'
                  }`}
                  aria-label={item.state === 'ok' ? 'healthy' : item.state === 'warn' ? 'attention' : 'offline'}
                />
              </li>
            ))}
          </ul>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <MiniStat label="Audit events" value={auditLast24h.length} hint="last 24 hours" />
            <MiniStat
              label="CCTV reviews"
              value={kpis.pendingCctvAlerts}
              tone={kpis.pendingCctvAlerts > 0 ? 'amber' : 'default'}
              hint="pending ANPR"
            />
          </div>
        </PanelCard>
      </div>

      {/* Facilities + activity */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard
          className="lg:col-span-2"
          title="Facility utilisation"
          subtitle="Occupied vs available slots across the network"
          icon={Building2}
          action={
            <button
              type="button"
              onClick={() => onSelectSection('infrastructure')}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
            >
              Infrastructure <ChevronRight className="w-3 h-3" />
            </button>
          }
        >
          {facilityPerformance.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No facilities configured"
              message="Create a parking facility to start collecting occupancy analytics."
            />
          ) : (
            <div className="space-y-4">
              <div className="slotix-chart-frame h-[190px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={facilityRows.map((row) => ({
                      name: row.code,
                      Occupied: row.occupiedSlots,
                      Available: row.availableSlots,
                    }))}
                    margin={{ top: 4, right: 4, left: -18, bottom: 0 }}
                    barGap={2}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#202427" vertical={false} />
                    <XAxis dataKey="name" {...chartAxisProps} />
                    <YAxis {...chartAxisProps} width={32} allowDecimals={false} />
                    <Tooltip
                      content={
                        <ChartTooltip valueFormatter={(value) => `${value} slots`} />
                      }
                    />
                    <Bar dataKey="Occupied" stackId="slots" fill="#1cd4c6" radius={[0, 0, 0, 0]} maxBarSize={44} />
                    <Bar dataKey="Available" stackId="slots" fill="#34d399" radius={[5, 5, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div className="space-y-3">
                {facilityRows.slice(0, 4).map((row) => (
                  <div key={row.id} className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-[11px]">
                        <span className="font-mono text-[10px] text-[#1CD4C6]">{row.code}</span>
                        <span className="truncate text-[#B7C4C9]">{row.name}</span>
                      </span>
                      <span className="font-mono text-[10.5px] text-[#5C6D75] tabular-nums">
                        {row.bookingsCount} bookings · {formatCurrency(Math.round(row.revenueDollars * 100))}
                      </span>
                    </div>
                    <UsageMeter
                      label="Occupied"
                      value={row.occupiedSlots}
                      total={row.totalSlots}
                      tone={row.totalSlots > 0 && row.occupiedSlots / row.totalSlots > 0.85 ? 'rose' : 'turquoise'}
                      hint={`${row.availableSlots} of ${row.totalSlots} slots available`}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </PanelCard>

        <PanelCard
          title="Recent administrative activity"
          subtitle="Latest audit log entries"
          icon={ShieldCheck}
          action={
            <button
              type="button"
              onClick={() => onSelectSection('security')}
              className="text-[11px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
            >
              Open
            </button>
          }
        >
          {recentAudit.length === 0 ? (
            <EmptyState
              icon={ShieldCheck}
              title="No audit activity yet"
              message="Administrative actions are recorded here as they happen."
            />
          ) : (
            <ol className="relative space-y-3 border-l border-[#222A2E] pl-4">
              {recentAudit.map((log) => (
                <li key={log.id} className="relative">
                  <span className="absolute -left-[1.32rem] top-1.5 h-1.5 w-1.5 rounded-full bg-[#1CD4C6] shadow-[0_0_8px_rgba(28,212,198,0.8)]" />
                  <div className="text-[11px] font-medium text-[#DCE6E9]">{humanizeAction(log.action)}</div>
                  <div className="truncate text-[10px] text-[#5C6D75]">
                    {log.actorEmail} · {log.entityType}
                  </div>
                  <div className="text-[10px] text-[#5C6D75]">{formatRelativeTime(log.createdAt)}</div>
                </li>
              ))}
            </ol>
          )}
          <div className="mt-3 grid grid-cols-2 gap-2">
            <MiniStat label="Events 24h" value={auditLast24h.length} />
            <MiniStat
              label="Distinct actors"
              value={new Set(auditLast24h.map((log) => log.actorEmail)).size}
            />
          </div>
        </PanelCard>
      </div>

      {/* Support + quick actions */}
      <div className="grid gap-4 lg:grid-cols-3">
        <PanelCard
          title="Customer support"
          subtitle="Reports and satisfaction"
          icon={MessageSquare}
          action={
            <button
              type="button"
              onClick={() => onSelectSection('support')}
              className="text-[11px] font-semibold text-[#1CD4C6] hover:text-[#5EEAD4] cursor-pointer"
            >
              Open
            </button>
          }
        >
          <div className="grid grid-cols-2 gap-2">
            <MiniStat label="Open / in review" value={openReports} tone={openReports > 0 ? 'amber' : 'default'} />
            <MiniStat label="Resolved" value={resolvedReports} tone="emerald" />
          </div>
          <div className="mt-3 flex items-center gap-3 rounded-xl border border-[#222A2E] bg-[#162228]/70 p-3">
            <div className="font-mono text-2xl font-bold text-amber-300 tabular-nums">
              {averageRating !== null ? averageRating.toFixed(1) : '—'}
            </div>
            <div>
              <div className="flex items-center gap-0.5 text-amber-300">
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    className={`w-3 h-3 ${averageRating !== null && n <= Math.round(averageRating) ? 'fill-current' : 'text-[#4A5054]'}`}
                  />
                ))}
              </div>
              <p className="text-[10.5px] text-[#5C6D75]">{feedback.length} customer reviews</p>
            </div>
          </div>
          {supportReports.length > 0 && (
            <ul className="mt-3 space-y-2">
              {supportReports.slice(0, 2).map((report) => (
                <li key={report.id} className="rounded-lg border border-[#222A2E] bg-[#15181A]/70 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] font-medium text-[#DCE6E9]">{report.subject}</span>
                    <StatusPill
                      tone={
                        report.status === 'open'
                          ? 'amber'
                          : report.status === 'resolved' || report.status === 'closed'
                            ? 'emerald'
                            : 'neutral'
                      }
                    >
                      {report.status.replace('_', ' ')}
                    </StatusPill>
                  </div>
                  <div className="truncate text-[10px] text-[#5C6D75]">
                    {report.reportRef} · {formatDateTime(report.createdAt)}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelCard>

        <PanelCard
          className="lg:col-span-2"
          title="Quick administrative actions"
          subtitle="Every console area one tap away"
        >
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
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#1CD4C6]/20 bg-[#1CD4C6]/10 text-[#1CD4C6]">
                    <Icon className="w-4 h-4" />
                  </span>
                  <span className="mt-1 text-xs font-semibold text-[#F2F6F8]">{action.label}</span>
                  <span className="truncate text-[10.5px] text-[#5C6D75]">{action.hint}</span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-[10.5px] text-[#5C6D75]">
            Metrics above are aggregated live from the platform database. No sample or estimated values are shown.
          </p>
        </PanelCard>
      </div>
    </div>
  );
}
