import React from 'react';
import NumberFlow from '@number-flow/react';

type IconComponent = React.ComponentType<{ className?: string }>;

/**
 * Geometric Slotix AI Brand Mark (custom inline SVG).
 */
export function SlotixLogo({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect
        x="1"
        y="1"
        width="34"
        height="34"
        rx="10"
        fill="#111A1E"
        stroke="#222A2E"
        strokeWidth="1.5"
      />
      <path
        d="M12.5 25V11H19.4C22.4 11 24.4 12.8 24.4 15.6C24.4 18.4 22.4 20.2 19.4 20.2H16V25H12.5Z"
        fill="#1CD4C6"
      />
      <path
        d="M16 14.1V17.1H19.1C20.3 17.1 21 16.5 21 15.6C21 14.7 20.3 14.1 19.1 14.1H16Z"
        fill="#0B1215"
      />
      <rect x="22" y="22.2" width="4.5" height="2.8" rx="1.4" fill="#15B8AB" />
    </svg>
  );
}

interface SurfaceCardProps extends React.HTMLAttributes<HTMLDivElement> {
  elevated?: boolean;
  interactive?: boolean;
}

export function SurfaceCard({
  elevated = false,
  interactive = false,
  className = '',
  children,
  ...rest
}: SurfaceCardProps) {
  return (
    <div
      className={`relative rounded-2xl border border-[#222A2E] ${
        elevated ? 'bg-[#162228]' : 'bg-[#111A1E]'
      } shadow-[0_16px_40px_-24px_rgba(0,0,0,0.9)] ${
        interactive ? 'slotix-lift hover:bg-[#162228]' : ''
      } ${className}`}
      {...rest}
    >
      {children}
    </div>
  );
}

interface ActionButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
}

export function ActionButton({
  variant = 'primary',
  size = 'md',
  className = '',
  type = 'button',
  ...rest
}: ActionButtonProps) {
  const sizeClasses =
    size === 'sm'
      ? 'px-3 py-2 text-xs rounded-lg min-h-[36px]'
      : 'px-4 py-2.5 text-xs rounded-xl min-h-[40px]';

  const variantClasses = {
    primary:
      'bg-[#1CD4C6] hover:bg-[#2ADFD2] text-[#062421] font-semibold disabled:bg-[#162228] disabled:text-[#5C6D75]',
    secondary:
      'bg-[#162228] hover:bg-[#1C2A31] hover:border-white/[0.13] text-[#F2F6F8] border border-[#222A2E] font-semibold disabled:opacity-50',
    ghost:
      'bg-transparent hover:bg-[#162228] text-[#8B9BA3] hover:text-[#F2F6F8] font-medium disabled:opacity-50',
    danger:
      'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/35 font-semibold disabled:opacity-50',
  }[variant];

  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 slotix-transition slotix-press cursor-pointer disabled:cursor-not-allowed ${sizeClasses} ${variantClasses} ${className}`}
      {...rest}
    />
  );
}

interface StatTileProps {
  label: string;
  value: React.ReactNode;
  sublabel?: string;
  accent?: 'default' | 'turquoise' | 'amber' | 'rose';
}

export function StatTile({ label, value, sublabel, accent = 'default' }: StatTileProps) {
  const valueColor = {
    default: 'text-[#F2F6F8]',
    turquoise: 'slotix-text-gradient',
    amber: 'text-amber-400',
    rose: 'text-rose-400',
  }[accent];

  return (
    <SurfaceCard className="slotix-panel slotix-lift p-4">
      <div className="text-xs text-[#8B9BA3]">{label}</div>
      <div className={`font-mono text-2xl font-bold mt-1.5 tabular-nums ${valueColor}`}>
        {value}
      </div>
      {sublabel && <div className="text-[11px] text-[#8B9BA3] mt-1 tabular-nums">{sublabel}</div>}
    </SurfaceCard>
  );
}

interface SectionHeaderProps {
  /** Optional: the workspace page already renders the primary <h1>. */
  title?: string;
  subtitle?: string;
  action?: React.ReactNode;
}

export function SectionHeader({ title, subtitle, action }: SectionHeaderProps) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0">
        {title && (
          <h2 className="flex items-center gap-2.5 text-xl lg:text-2xl font-bold text-[#F2F6F8]">
            <span
              aria-hidden="true"
              className="h-5 w-1 rounded-full bg-[linear-gradient(180deg,#1CD4C6,#5CC9DE)] shadow-[0_0_12px_rgba(28,212,198,0.6)]"
            />
            <span className="truncate">{title}</span>
          </h2>
        )}
        {subtitle && <p className="text-xs text-[#8B9BA3] mt-1">{subtitle}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function SkeletonBlock({ className = '' }: { className?: string }) {
  return <div aria-hidden="true" className={`slotix-skeleton rounded-xl ${className}`} />;
}

/* --------------------------------------------------------------------------
   Premium dashboard primitives
   -------------------------------------------------------------------------- */

export type MetricAccent = 'turquoise' | 'emerald' | 'cyan' | 'amber' | 'rose' | 'violet';

const ACCENT_HEX: Record<MetricAccent, string> = {
  turquoise: '#1cd4c6',
  emerald: '#34d399',
  cyan: '#5cc9de',
  amber: '#fbbf24',
  rose: '#fb7185',
  violet: '#a78bfa',
};

/**
 * Counts a number up when it mounts or changes. Honours reduced-motion by
 * jumping straight to the target value.
 */
export function AnimatedNumber({
  value,
  format = (n) => Math.round(n).toLocaleString('en-IN'),
  duration = 850,
  className = '',
}: {
  value: number;
  format?: (n: number) => string;
  duration?: number;
  className?: string;
}) {
  const target = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = React.useState(target);
  const displayRef = React.useRef(target);

  React.useEffect(() => {
    const from = displayRef.current;
    const reduce =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reduce || from === target) {
      displayRef.current = target;
      setDisplay(target);
      return;
    }

    let frame = 0;
    const startedAt = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      const next = from + (target - from) * eased;
      displayRef.current = next;
      setDisplay(next);
      if (progress < 1) {
        frame = requestAnimationFrame(step);
      } else {
        displayRef.current = target;
        setDisplay(target);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);

  return <span className={className}>{format(display)}</span>;
}

interface MetricCardProps {
  label: string;
  icon?: IconComponent;
  value?: React.ReactNode;
  numericValue?: number;
  formatValue?: (n: number) => string;
  /** When set, the value rolls with NumberFlow using this Intl format. */
  numberFormat?: React.ComponentProps<typeof NumberFlow>['format'];
  sublabel?: React.ReactNode;
  footer?: React.ReactNode;
  accent?: MetricAccent;
  className?: string;
}

/** Glass KPI tile with an optional count-up value and accent hairline. */
export function MetricCard({
  label,
  icon: Icon,
  value,
  numericValue,
  formatValue,
  numberFormat,
  sublabel,
  footer,
  accent = 'turquoise',
  className = '',
}: MetricCardProps) {
  const accentHex = ACCENT_HEX[accent];
  return (
    <SurfaceCard
      className={`slotix-kpi slotix-lift p-4 sm:p-[1.1rem] ${className}`}
      style={
        {
          '--kpi-accent': accentHex,
          '--kpi-glow': `color-mix(in srgb, ${accentHex} 20%, transparent)`,
        } as React.CSSProperties
      }
    >
      <div className="relative z-10 flex items-start justify-between gap-3">
        <div className="text-[10.5px] font-semibold uppercase tracking-[0.13em] text-[#7D8D95] leading-tight">
          {label}
        </div>
        {Icon && (
          <span className="slotix-kpi-icon shrink-0">
            <Icon className="w-4 h-4" />
          </span>
        )}
      </div>
      <div className="relative z-10 mt-2.5 font-mono text-[26px] leading-none font-bold text-[#F2F6F8] slotix-stat-value">
        {numericValue !== undefined ? (
          numberFormat ? (
            <NumberFlow value={numericValue} locales="en-IN" format={numberFormat} />
          ) : (
            <AnimatedNumber value={numericValue} format={formatValue} />
          )
        ) : (
          value
        )}
      </div>
      {sublabel && (
        <div className="relative z-10 mt-2 text-[11px] text-[#8B9BA3] leading-snug">{sublabel}</div>
      )}
      {footer && <div className="relative z-10 mt-2.5">{footer}</div>}
    </SurfaceCard>
  );
}

/** Titled content panel used across the dashboards. */
export function PanelCard({
  title,
  subtitle,
  icon: Icon,
  action,
  children,
  className = '',
  bodyClassName = '',
}: {
  title?: string;
  subtitle?: string;
  icon?: IconComponent;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <SurfaceCard className={`slotix-panel p-5 ${className}`}>
      {(title || action) && (
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            {title && (
              <h3 className="flex items-center gap-2 text-sm font-semibold text-[#F2F6F8]">
                {Icon && <Icon className="w-4 h-4 text-[#1CD4C6] shrink-0" />}
                <span className="truncate">{title}</span>
              </h3>
            )}
            {subtitle && <p className="text-[11px] text-[#8B9BA3] mt-0.5">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </SurfaceCard>
  );
}

export function UsageMeter({
  label,
  value,
  total,
  tone = 'turquoise',
  hint,
}: {
  label: string;
  value: number;
  total: number;
  tone?: 'turquoise' | 'emerald' | 'amber' | 'rose';
  hint?: React.ReactNode;
}) {
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((value / total) * 100))) : 0;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-[#B7C4C9] truncate">{label}</span>
        <span className="font-mono text-[#F2F6F8] tabular-nums shrink-0">{pct}%</span>
      </div>
      <div
        className="slotix-meter"
        role="progressbar"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <span style={{ width: `${pct}%` }} data-tone={tone} />
      </div>
      {hint && <div className="text-[10.5px] text-[#5C6D75] tabular-nums">{hint}</div>}
    </div>
  );
}

export function StatusPill({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: 'neutral' | 'accent' | 'emerald' | 'amber' | 'rose';
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={`slotix-chip ${className}`} data-tone={tone === 'neutral' ? undefined : tone}>
      {children}
    </span>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  message,
  action,
  className = '',
}: {
  icon?: IconComponent;
  title: string;
  message?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#222A2E] bg-[#14171a]/60 px-4 py-8 text-center ${className}`}
    >
      {Icon && <Icon className="w-5 h-5 text-[#4E5E66]" />}
      <p className="text-xs font-semibold text-[#B7C4C9]">{title}</p>
      {message && <p className="max-w-sm text-[11px] text-[#5C6D75] leading-relaxed">{message}</p>}
      {action}
    </div>
  );
}

/** Lightweight SVG trend line for KPI cards (no chart library needed). */
export function Sparkline({
  values,
  tone = '#1cd4c6',
  className = 'h-8 w-full',
}: {
  values: number[];
  tone?: string;
  className?: string;
}) {
  const points = values.length > 1 ? values : [0, ...values];
  const max = Math.max(...points);
  const min = Math.min(...points);
  const span = max - min || 1;
  const step = 100 / (points.length - 1);
  const path = points
    .map((value, index) => {
      const x = index * step;
      const y = 30 - ((value - min) / span) * 26;
      return `${index === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');
  const area = `${path} L100,32 L0,32 Z`;
  const id = React.useId();
  return (
    <svg
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={tone} stopOpacity="0.35" />
          <stop offset="100%" stopColor={tone} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${id})`} />
      <path d={path} fill="none" stroke={tone} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Dark, rounded tooltip body shared by every Recharts panel. */
export function ChartTooltip({
  active,
  payload,
  label,
  valueFormatter,
  labelFormatter,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{
    name?: string | number;
    value?: number | string;
    color?: string;
    dataKey?: string | number;
  }>;
  label?: string | number;
  valueFormatter?: (value: number, name: string) => string;
  labelFormatter?: (label: string | number) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="slotix-recharts-tip">
      {label !== undefined && (
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[#8B9BA3]">
          {labelFormatter ? labelFormatter(label) : String(label)}
        </div>
      )}
      <div className="space-y-0.5">
        {payload.map((entry, index) => {
          const name = String(entry.name ?? entry.dataKey ?? '');
          const numeric = typeof entry.value === 'number' ? entry.value : Number(entry.value ?? 0);
          return (
            <div key={`${name}-${index}`} className="flex items-center gap-2 tabular-nums">
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-full shrink-0"
                style={{ backgroundColor: entry.color || '#1CD4C6' }}
              />
              <span className="text-[#8B9BA3]">{name}</span>
              <span className="ml-auto font-mono font-semibold text-[#F2F6F8]">
                {valueFormatter ? valueFormatter(numeric, name) : numeric.toLocaleString('en-IN')}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Shared Recharts axis styling so every chart matches the dark theme. */
export const chartAxisProps = {
  stroke: '#4E5E66',
  tick: { fill: '#7D8D95', fontSize: 10 },
  tickLine: false,
  axisLine: { stroke: '#222A2E' },
} as const;

/** Compact metric used inside panels (label, value, hint). */
export function MiniStat({
  label,
  value,
  hint,
  tone = 'default',
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: 'default' | 'emerald' | 'amber' | 'rose' | 'accent';
}) {
  const toneClass = {
    default: 'text-[#F2F6F8]',
    emerald: 'text-emerald-400',
    amber: 'text-amber-300',
    rose: 'text-rose-400',
    accent: 'text-[#1CD4C6]',
  }[tone];
  return (
    <div className="rounded-xl border border-[#222A2E] bg-[#162228]/70 px-3 py-2.5">
      <div className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5C6D75]">
        {label}
      </div>
      <div className={`mt-1 font-mono text-base font-bold tabular-nums ${toneClass}`}>{value}</div>
      {hint && <div className="mt-0.5 text-[10px] text-[#5C6D75] tabular-nums">{hint}</div>}
    </div>
  );
}
