import { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../services/api';
import {
  AnalyticsPayload,
  OverstayApiRow,
  RangeKey,
  ReportsDataset,
  buildDataset,
  rangeDates,
} from './reportsData';

/**
 * Loads the manager analytics dataset for one range and facility.
 *
 * A failed or empty response never leaves the page blank: `buildDataset` fills
 * the gaps with a deterministic sample and the view shows the Demo Data badge.
 */
export function useReportsData(range: RangeKey, locationId: string) {
  const [data, setData] = useState<ReportsDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      const { from, to } = rangeDates(range);
      const query = new URLSearchParams({ from, to });
      if (locationId) query.set('locationId', locationId);

      try {
        const [analytics, overstay] = await Promise.all([
          apiRequest<AnalyticsPayload>(`/api/manager/ops/analytics?${query.toString()}`),
          apiRequest<{ overstays: OverstayApiRow[] }>('/api/manager/ops/overstay').catch(() => null),
        ]);
        if (signal?.aborted) return;
        setData(buildDataset(range, locationId, analytics, overstay?.overstays ?? []));
        setError(null);
      } catch (loadError) {
        if (signal?.aborted) return;
        setData(buildDataset(range, locationId, null, null));
        setError(loadError instanceof Error ? loadError.message : 'Unable to load live reports.');
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [range, locationId]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return { data, loading, error, reload: () => load() };
}
