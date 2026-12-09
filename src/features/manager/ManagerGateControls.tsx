import React from 'react';
import { motion } from 'motion/react';
import { ArrowDownLeft, ArrowUpRight, Loader2 } from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useToast } from '../../components/Toast';

interface GateLocation {
  id: number;
  name: string;
  code: string;
}

/**
 * Manual gate override. There is no barrier hardware API in this build, so the
 * server records the operator action as an audited gate-override event.
 */
export function ManagerGateControls({
  locations,
  defaultLocationId,
  onDone,
}: {
  locations: GateLocation[];
  defaultLocationId?: number | null;
  onDone?: () => void;
}) {
  const { notify } = useToast();
  const [locationId, setLocationId] = React.useState<number | null>(
    defaultLocationId ?? locations[0]?.id ?? null
  );
  const [busy, setBusy] = React.useState<'entry' | 'exit' | null>(null);
  const [lastAction, setLastAction] = React.useState<{
    gate: 'entry' | 'exit';
    at: string;
    locationName: string;
  } | null>(null);

  React.useEffect(() => {
    if (locationId === null && locations[0]) setLocationId(locations[0].id);
  }, [locations, locationId]);

  const trigger = async (gate: 'entry' | 'exit') => {
    if (!locationId) {
      notify('Select an assigned facility before opening a gate.', 'error');
      return;
    }
    const location = locations.find((row) => row.id === locationId);
    setBusy(gate);
    try {
      await apiRequest(`/api/manager/gates/${gate}`, {
        method: 'POST',
        body: { locationId, reason: `Manual ${gate} gate override from manager console` },
      });
      const at = new Date().toISOString();
      setLastAction({ gate, at, locationName: location?.name ?? 'facility' });
      notify(
        `${gate === 'entry' ? 'Entry' : 'Exit'} gate opened at ${location?.name ?? 'the facility'}. Override logged.`,
        'success'
      );
      onDone?.();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to open the gate.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-xl border border-white/[0.07] bg-[#111A1E] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#8B9BA3]">
            Manual gate controls
          </h3>
          <p className="mt-1 text-[11px] text-[#5C6D75]">
            Opens the barrier for one vehicle. Each action is written to the audit log.
          </p>
        </div>
        {locations.length > 1 && (
          <select
            value={locationId ?? ''}
            onChange={(event) => setLocationId(Number(event.target.value))}
            aria-label="Facility for manual gate control"
            className="rounded-lg border border-[#222A2E] bg-[#0B1215] px-2.5 py-1.5 text-[11px] text-[#DCE6E9] focus:outline-none focus:border-[#1CD4C6]"
          >
            {locations.map((row) => (
              <option key={row.id} value={row.id}>
                {row.code} · {row.name}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="mt-3 grid gap-2 sm:grid-cols-2">
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={() => void trigger('entry')}
          disabled={busy !== null || !locationId}
          className="slotix-press inline-flex items-center justify-center gap-2 rounded-lg border border-[#1CD4C6]/35 bg-[#1CD4C6]/[0.08] px-3 py-2.5 text-[11.5px] font-semibold text-[#1CD4C6] hover:bg-[#1CD4C6]/[0.14] disabled:opacity-45 cursor-pointer"
        >
          {busy === 'entry' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ArrowDownLeft className="h-3.5 w-3.5" />
          )}
          Open Entry Gate
        </motion.button>
        <motion.button
          type="button"
          whileTap={{ scale: 0.97 }}
          onClick={() => void trigger('exit')}
          disabled={busy !== null || !locationId}
          className="slotix-press inline-flex items-center justify-center gap-2 rounded-lg border border-[#222A2E] bg-[#162228] px-3 py-2.5 text-[11.5px] font-semibold text-[#DCE6E9] hover:border-white/[0.13] disabled:opacity-45 cursor-pointer"
        >
          {busy === 'exit' ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ArrowUpRight className="h-3.5 w-3.5" />
          )}
          Open Exit Gate
        </motion.button>
      </div>

      {lastAction && (
        <p className="mt-2.5 font-mono text-[9.5px] tabular-nums text-[#5C6D75]">
          Last override: {lastAction.gate} · {lastAction.locationName} ·{' '}
          {new Date(lastAction.at).toLocaleTimeString('en-IN', { hour12: false })}
        </p>
      )}
    </section>
  );
}

export default ManagerGateControls;
