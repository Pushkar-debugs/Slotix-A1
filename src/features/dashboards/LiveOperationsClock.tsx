import React from 'react';
import { Activity, MapPin, ShieldCheck } from 'lucide-react';
import { SurfaceCard, StatusPill } from '../../components/ui/SlotixUI';

interface LiveOperationsClockProps {
  /** Epoch milliseconds. Passed in so the parent owns the single ticking interval. */
  nowMs: number;
  overstayCount: number;
  activeSessions: number;
  facilityCount: number;
  graceMinutes?: number;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Premium real-time operations clock for Overstay Monitoring.
 *
 * The parent owns the one-second interval; this component only formats the
 * supplied timestamp. Because it renders from absolute epoch time, returning
 * from a background tab shows the correct time immediately instead of drifting.
 */
export function LiveOperationsClock({
  nowMs,
  overstayCount,
  activeSessions,
  facilityCount,
  graceMinutes = 15,
}: LiveOperationsClockProps) {
  const date = new Date(nowMs);
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';

  const parts = React.useMemo(() => {
    const formatter = new Intl.DateTimeFormat('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      timeZone,
    });
    const collected: Record<string, string> = {};
    for (const part of formatter.formatToParts(date)) {
      if (part.type !== 'literal') collected[part.type] = part.value;
    }
    const rawHour = Number(collected.hour ?? '0');
    const dayPeriod = (collected.dayPeriod || (rawHour >= 12 ? 'PM' : 'AM')).toUpperCase();
    return {
      hours: pad2(Number.isFinite(rawHour) ? rawHour : 0),
      minutes: collected.minute ?? '00',
      seconds: collected.second ?? '00',
      dayPeriod,
    };
  }, [date, timeZone]);

  const weekday = date.toLocaleDateString('en-IN', { weekday: 'long', timeZone });
  const calendarDate = date.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone,
  });
  const seconds = Number(parts.seconds) || 0;
  const ringCircumference = 2 * Math.PI * 26;

  return (
    <SurfaceCard className="slotix-hero relative overflow-hidden p-5 sm:p-6">
      <div className="relative z-10 flex flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <span className="slotix-live-pill">Live operations</span>
            <StatusPill tone={overstayCount > 0 ? 'rose' : 'emerald'}>
              {overstayCount > 0 ? `${overstayCount} overstay` : 'All within window'}
            </StatusPill>
          </div>
          <div className="text-right">
            <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#5C6D75]">
              {weekday}
            </div>
            <div className="text-[11px] text-[#B7C4C9] tabular-nums">{calendarDate}</div>
          </div>
        </div>

        <div className="flex flex-wrap items-end justify-between gap-5">
          <div className="min-w-0">
            <div className="flex items-end gap-2 sm:gap-3">
              <time
                dateTime={date.toISOString()}
                className="flex items-end gap-1.5 font-mono font-bold leading-none text-[#F2F6F8]"
                aria-label={`Current time ${parts.hours}:${parts.minutes}:${parts.seconds} ${parts.dayPeriod}`}
              >
                <span className="text-[42px] sm:text-[54px] tracking-tight tabular-nums">
                  {parts.hours}
                </span>
                <span className="pb-2 text-[26px] sm:text-[32px] text-[#3F484B]">:</span>
                <span className="text-[42px] sm:text-[54px] tracking-tight tabular-nums">
                  {parts.minutes}
                </span>
                <span className="pb-2 text-[26px] sm:text-[32px] text-[#3F484B]">:</span>
                <span className="text-[28px] sm:text-[36px] tracking-tight tabular-nums text-[#1CD4C6] [text-shadow:0_0_22px_rgba(28,212,198,0.35)]">
                  {parts.seconds}
                </span>
              </time>
              <span className="mb-1 rounded-md border border-[#1CD4C6]/25 bg-[#1CD4C6]/10 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#5EEAD4]">
                {parts.dayPeriod}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-[#5C6D75]">
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3 h-3" /> {facilityCount} facilit{facilityCount === 1 ? 'y' : 'ies'}
              </span>
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="w-3 h-3" /> {graceMinutes} min grace
              </span>
              <span className="font-mono">{timeZone}</span>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="relative h-[68px] w-[68px] shrink-0" aria-hidden="true">
              <svg viewBox="0 0 64 64" className="h-full w-full -rotate-90">
                <circle cx="32" cy="32" r="26" fill="none" stroke="rgba(255,255,255,0.07)" strokeWidth="4" />
                <circle
                  cx="32"
                  cy="32"
                  r="26"
                  fill="none"
                  stroke="url(#slotixClockRing)"
                  strokeWidth="4"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringCircumference * (1 - seconds / 60)}
                  style={{ transition: 'stroke-dashoffset 950ms linear' }}
                />
                <defs>
                  <linearGradient id="slotixClockRing" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#1CD4C6" />
                    <stop offset="100%" stopColor="#5CC9DE" />
                  </linearGradient>
                </defs>
              </svg>
              <span className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="font-mono text-[15px] font-bold text-[#F2F6F8] tabular-nums">
                  {seconds}
                </span>
                <span className="text-[8px] uppercase tracking-[0.12em] text-[#5C6D75]">sec</span>
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-[#222A2E] bg-[#111518]/80 px-3 py-2">
                <div className="flex items-center gap-1 text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[#5C6D75]">
                  <Activity className="w-2.5 h-2.5" /> Active
                </div>
                <div className="mt-0.5 font-mono text-lg font-bold text-emerald-300 tabular-nums">
                  {activeSessions}
                </div>
              </div>
              <div className="rounded-xl border border-[#222A2E] bg-[#111518]/80 px-3 py-2">
                <div className="text-[9.5px] font-semibold uppercase tracking-[0.1em] text-[#5C6D75]">
                  Overstaying
                </div>
                <div
                  className={`mt-0.5 font-mono text-lg font-bold tabular-nums ${
                    overstayCount > 0 ? 'text-rose-300' : 'text-[#F2F6F8]'
                  }`}
                >
                  {overstayCount}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </SurfaceCard>
  );
}
