import React from 'react';
import { Command } from 'cmdk';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowRight, Building2, Camera, Hash, Search, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../services/api';
import { CctvEventRecord, LocationSummary } from '../types/slotix';
import { PlateBadge } from './PlateBadge';

export interface PaletteDestination {
  id: string;
  label: string;
  group: string;
  icon: React.ComponentType<{ className?: string }>;
  locked?: boolean;
}

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  destinations: PaletteDestination[];
  onSelectDestination: (id: string) => void;
  onSelectFacility?: (locationId: number) => void;
  canReadLiveData?: boolean;
}

/**
 * Ctrl+K / ⌘K quick switcher: jump between views, switch assigned facilities
 * and copy a recent plate without leaving the keyboard.
 */
export function CommandPalette({
  open,
  onOpenChange,
  destinations,
  onSelectDestination,
  onSelectFacility,
  canReadLiveData = false,
}: CommandPaletteProps) {
  const [locations, setLocations] = React.useState<LocationSummary[]>([]);
  const [plates, setPlates] = React.useState<CctvEventRecord[]>([]);

  React.useEffect(() => {
    if (!open || !canReadLiveData) return;
    let cancelled = false;
    void apiRequest<{ locations: LocationSummary[] }>('/api/manager/dashboard')
      .then((res) => {
        if (!cancelled) setLocations(res.locations ?? []);
      })
      .catch(() => undefined);
    void apiRequest<{ events: CctvEventRecord[] }>('/api/cctv-events')
      .then((res) => {
        if (!cancelled) setPlates((res.events ?? []).filter((event) => event.plateText));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, canReadLiveData]);

  const groups = React.useMemo(() => {
    const map = new Map<string, PaletteDestination[]>();
    for (const item of destinations) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()];
  }, [destinations]);

  const run = (action: () => void) => {
    onOpenChange(false);
    // Let the overlay start its exit before the workspace changes.
    window.setTimeout(action, 40);
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[70] flex items-start justify-center px-4 pt-[12vh]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
        >
          <button
            type="button"
            aria-label="Close command palette"
            onClick={() => onOpenChange(false)}
            className="absolute inset-0 bg-[#05090B]/70 backdrop-blur-[3px] cursor-default"
          />
          <motion.div
            initial={{ opacity: 0, y: -8, scale: 0.99 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.995 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="relative w-full max-w-[560px] overflow-hidden rounded-xl border border-white/[0.08] bg-[#111A1E] shadow-[0_40px_90px_-40px_rgba(0,0,0,0.95)]"
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
          >
            <Command
              label="Quick switcher"
              loop
              className="text-[#F2F6F8]"
              onKeyDown={(event) => {
                if (event.key === 'Escape') onOpenChange(false);
              }}
            >
              <div className="flex items-center gap-2.5 border-b border-white/[0.07] px-3.5">
                <Search className="h-4 w-4 shrink-0 text-[#5C6D75]" />
                <Command.Input
                  autoFocus
                  placeholder="Search views, facilities or plates…"
                  className="h-11 w-full bg-transparent text-[13px] text-[#F2F6F8] outline-none placeholder:text-[#5C6D75]"
                />
                <kbd className="rounded border border-white/[0.08] bg-[#162228] px-1.5 py-0.5 font-mono text-[10px] text-[#5C6D75]">
                  ESC
                </kbd>
              </div>

              <Command.List className="obs-scroll max-h-[min(56vh,420px)] overflow-y-auto p-2">
                <Command.Empty className="px-3 py-8 text-center text-[12px] text-[#5C6D75]">
                  No matches. Try a view name, facility code or plate.
                </Command.Empty>

                {groups.map(([group, items]) => (
                  <Command.Group
                    key={group}
                    heading={group}
                    className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.08em] [&_[cmdk-group-heading]]:text-[#5C6D75]"
                  >
                    {items.map((item) => (
                      <PaletteItem
                        key={item.id}
                        value={`${group} ${item.label}`}
                        onSelect={() => run(() => onSelectDestination(item.id))}
                      >
                        <item.icon className="h-3.5 w-3.5 shrink-0 text-[#8B9BA3]" />
                        <span className="truncate text-[12.5px]">{item.label}</span>
                        {item.locked && <ShieldCheck className="ml-auto h-3 w-3 text-[#5C6D75]" />}
                        <ArrowRight className="ml-auto h-3 w-3 text-[#3C4A50]" />
                      </PaletteItem>
                    ))}
                  </Command.Group>
                ))}

                {locations.length > 0 && (
                  <Command.Group
                    heading="Assigned facilities"
                    className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.08em] [&_[cmdk-group-heading]]:text-[#5C6D75]"
                  >
                    {locations.map((loc) => (
                      <PaletteItem
                        key={`loc-${loc.id}`}
                        value={`facility ${loc.code} ${loc.name}`}
                        onSelect={() =>
                          run(() => {
                            onSelectFacility?.(loc.id);
                            onSelectDestination('manager_slots');
                          })
                        }
                      >
                        <Building2 className="h-3.5 w-3.5 shrink-0 text-[#8B9BA3]" />
                        <span className="obs-mono text-[11px] text-[#1CD4C6]">{loc.code}</span>
                        <span className="truncate text-[12.5px] text-[#B7C4C9]">{loc.name}</span>
                      </PaletteItem>
                    ))}
                  </Command.Group>
                )}

                {plates.length > 0 && (
                  <Command.Group
                    heading="Recent plates"
                    className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[0.08em] [&_[cmdk-group-heading]]:text-[#5C6D75]"
                  >
                    {plates.slice(0, 8).map((event) => (
                      <PaletteItem
                        key={`plate-${event.id}`}
                        value={`plate ${event.plateText} ${event.cameraName ?? ''}`}
                        onSelect={() =>
                          run(() => {
                            void navigator.clipboard
                              ?.writeText(event.plateText ?? '')
                              .catch(() => undefined);
                          })
                        }
                      >
                        <Hash className="h-3.5 w-3.5 shrink-0 text-[#8B9BA3]" />
                        <PlateBadge
                          plate={event.plateText ?? ''}
                          confidence={event.confidence}
                          showCopy={false}
                          size="sm"
                        />
                        <span className="ml-auto truncate text-[10.5px] text-[#5C6D75]">
                          {event.cameraName || `Camera ${event.sourceCameraId}`}
                        </span>
                      </PaletteItem>
                    ))}
                  </Command.Group>
                )}

                {canReadLiveData && plates.length === 0 && locations.length === 0 && (
                  <div className="flex items-center gap-2 px-3 py-4 text-[11px] text-[#5C6D75]">
                    <Camera className="h-3.5 w-3.5" /> No live reads or facilities loaded yet.
                  </div>
                )}
              </Command.List>

              <div className="flex items-center justify-between border-t border-white/[0.07] px-3.5 py-2 text-[10px] text-[#5C6D75]">
                <span className="flex items-center gap-1.5">
                  <kbd className="rounded border border-white/[0.08] bg-[#162228] px-1 py-0.5 font-mono">
                    ↑↓
                  </kbd>
                  navigate
                  <kbd className="ml-2 rounded border border-white/[0.08] bg-[#162228] px-1 py-0.5 font-mono">
                    ↵
                  </kbd>
                  open
                </span>
                <span>Slotix AI · quick switcher</span>
              </div>
            </Command>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function PaletteItem({
  value,
  onSelect,
  children,
}: {
  value: string;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <Command.Item
      value={value}
      onSelect={onSelect}
      className="flex cursor-pointer items-center gap-2.5 rounded-lg border border-transparent px-2 py-[7px] text-[#B7C4C9] transition-colors duration-150 data-[selected=true]:border-white/[0.07] data-[selected=true]:bg-[#162228] data-[selected=true]:text-[#F2F6F8]"
    >
      {children}
    </Command.Item>
  );
}

export default CommandPalette;
