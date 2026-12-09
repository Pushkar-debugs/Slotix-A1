import { RouteTravelMode } from '../types/slotix';

/**
 * Formats an integer minor-unit amount (paise/cents) for display.
 *
 * Slotix stores money in minor units and the platform currency is INR, so the
 * default locale is `en-IN` (₹1,25,000 grouping). Whole-rupee amounts drop the
 * trailing `.00`; paise are only shown when they actually exist. Stored values
 * are never converted — this is a presentation-only formatter.
 */
export function formatCurrency(cents: number, currency = 'INR'): string {
  const amount = (cents || 0) / 100;
  const hasPaise = Math.round(Math.abs(amount) * 100) % 100 !== 0;
  const formatter = new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return formatter.format(amount);
}

/** Compact INR label for tight chart axes: ₹1.2L, ₹25.0K, ₹950. */
export function formatCurrencyCompact(cents: number, currency = 'INR'): string {
  const amount = (cents || 0) / 100;
  const symbol = currency === 'INR' ? '₹' : '';
  const abs = Math.abs(amount);
  if (abs >= 10000000) return `${symbol}${(amount / 10000000).toFixed(1)}Cr`;
  if (abs >= 100000) return `${symbol}${(amount / 100000).toFixed(1)}L`;
  if (abs >= 1000) return `${symbol}${(amount / 1000).toFixed(1)}K`;
  return `${symbol}${Math.round(amount)}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('en-IN').format(Number.isFinite(value) ? value : 0);
}

export function formatPercent(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(digits)}%`;
}

export function formatDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '—';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDurationMillis(millis: number): string {
  if (!Number.isFinite(millis) || millis <= 0) return '—';
  const totalMin = Math.max(1, Math.round(millis / 60000));
  if (totalMin < 60) return `${totalMin} min`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Relative "2 min ago" style label for activity feeds. */
export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '—';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '—';
  const diff = Math.max(0, nowMs - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} d ago`;
  return formatDateTime(iso);
}

export function formatCountdown(targetIso: string, nowMs: number): {
  label: string;
  isOverdue: boolean;
} {
  const diffSec = Math.floor((new Date(targetIso).getTime() - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  const formatted = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return {
    label: diffSec < 0 ? `+${formatted} over` : formatted,
    isOverdue: diffSec < 0,
  };
}

export function formatElapsed(startIso: string, nowMs: number): string {
  const diffSec = Math.max(0, Math.floor((nowMs - new Date(startIso).getTime()) / 1000));
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function buildGoogleMapsNavigationUrl(params: {
  destinationLat: number;
  destinationLng: number;
  originLat?: number | null;
  originLng?: number | null;
  travelMode?: RouteTravelMode;
}): string {
  const modeMap: Record<RouteTravelMode, string> = {
    DRIVING: 'driving',
    WALKING: 'walking',
    BICYCLING: 'bicycling',
    TWO_WHEELER: 'driving',
  };
  const query = new URLSearchParams({
    api: '1',
    destination: `${params.destinationLat},${params.destinationLng}`,
    travelmode: modeMap[params.travelMode || 'DRIVING'],
  });
  if (
    typeof params.originLat === 'number' &&
    typeof params.originLng === 'number' &&
    Number.isFinite(params.originLat) &&
    Number.isFinite(params.originLng)
  ) {
    query.set('origin', `${params.originLat},${params.originLng}`);
  }
  return `https://www.google.com/maps/dir/?${query.toString()}`;
}
