import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  CalendarOff,
  DatabaseBackup,
  Layers,
  Plus,
  RefreshCw,
  ShieldBan,
  ShieldCheck,
  Tag,
  UserPlus,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useToast } from '../../components/Toast';
import { ActionButton, SectionHeader, SurfaceCard, StatTile } from '../../components/ui/SlotixUI';
import { formatDateTime } from '../../utils/format';

const inputClass =
  'w-full rounded-lg border border-[#32383B] bg-[#111A1E] px-3 py-2 text-xs text-[#F2F6F8] outline-none focus:border-[#1CD4C6]';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface LocationOption {
  id: number;
  name: string;
  code: string;
}

interface CategoryRow {
  id: number;
  code: string;
  name: string;
  vehicleType: string;
  hourlyRateCents: number;
  capacity: number;
  description: string | null;
  isActive: boolean;
  linkedSlots: number;
}

interface HoursRow {
  id: number;
  dayOfWeek: number;
  openTime: string;
  closeTime: string;
  isClosed: boolean;
}

interface ClosureRow {
  id: number;
  startsAt: string;
  endsAt: string;
  reason: string | null;
}

interface ZoneRow {
  id: number;
  name: string;
  floor: string;
  totalSlots: number;
  availableSlots: number;
  occupiedSlots: number;
}

interface SlotRow {
  id: number;
  slotCode: string;
  zoneId: number;
  vehicleType: string;
  operationalStatus: string;
  categoryId: number | null;
}

const EMPTY_CATEGORY = {
  code: '',
  name: '',
  vehicleType: 'car',
  rate: '2.50',
  capacity: '0',
  description: '',
};

export function AdminParkingConfigPanel({ locations }: { locations: LocationOption[] }) {
  const { notify } = useToast();
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [categoryForm, setCategoryForm] = useState({ ...EMPTY_CATEGORY });
  const [busy, setBusy] = useState<string | null>(null);

  const [locationId, setLocationId] = useState('');
  const [hours, setHours] = useState<HoursRow[]>([]);
  const [closures, setClosures] = useState<ClosureRow[]>([]);
  const [closureForm, setClosureForm] = useState({ startsAt: '', endsAt: '', reason: '' });
  const [zones, setZones] = useState<ZoneRow[]>([]);
  const [slots, setSlots] = useState<SlotRow[]>([]);
  const [zoneForm, setZoneForm] = useState({ name: '', floor: '' });

  const loadCategories = useCallback(async () => {
    try {
      const res = await apiRequest<{ categories: CategoryRow[] }>('/api/admin/config/categories');
      setCategories(res.categories);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load categories.', 'error');
    }
  }, [notify]);

  const loadLocationConfig = useCallback(
    async (id: string) => {
      if (!id) {
        setHours([]);
        setClosures([]);
        setZones([]);
        setSlots([]);
        return;
      }
      try {
        const [hoursRes, closureRes, zoneRes] = await Promise.all([
          apiRequest<{ hours: HoursRow[] }>(
            `/api/admin/config/locations/${id}/operating-hours`
          ),
          apiRequest<{ closures: ClosureRow[] }>(`/api/admin/config/locations/${id}/closures`),
          apiRequest<{ zones: ZoneRow[]; slots: SlotRow[] }>(
            `/api/admin/config/locations/${id}/zones`
          ),
        ]);
        setHours(hoursRes.hours);
        setClosures(closureRes.closures);
        setZones(zoneRes.zones);
        setSlots(zoneRes.slots);
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Unable to load facility configuration.', 'error');
      }
    },
    [notify]
  );

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  useEffect(() => {
    void loadLocationConfig(locationId);
  }, [locationId, loadLocationConfig]);

  const createCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('category');
    try {
      await apiRequest('/api/admin/config/categories', {
        method: 'POST',
        body: {
          code: categoryForm.code,
          name: categoryForm.name,
          vehicleType: categoryForm.vehicleType,
          hourlyRateCents: Math.round(Number(categoryForm.rate) * 100),
          capacity: Number(categoryForm.capacity) || 0,
          description: categoryForm.description,
        },
      });
      notify('Parking category created.', 'success');
      setCategoryForm({ ...EMPTY_CATEGORY });
      await loadCategories();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to create category.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const updateCategory = async (row: CategoryRow, patch: Record<string, unknown>) => {
    setBusy(`cat-${row.id}`);
    try {
      await apiRequest(`/api/admin/config/categories/${row.id}`, { method: 'PATCH', body: patch });
      notify(`Category ${row.name} updated.`, 'success');
      await loadCategories();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to update category.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const saveHours = async () => {
    if (!locationId) return;
    setBusy('hours');
    try {
      await apiRequest(`/api/admin/config/locations/${locationId}/operating-hours`, {
        method: 'PUT',
        body: {
          hours: hours.map((row) => ({
            dayOfWeek: row.dayOfWeek,
            openTime: row.openTime,
            closeTime: row.closeTime,
            isClosed: row.isClosed,
          })),
        },
      });
      notify('Operating hours saved. New bookings outside these hours are blocked.', 'success');
      await loadLocationConfig(locationId);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to save operating hours.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const addClosure = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!locationId) return;
    setBusy('closure');
    try {
      await apiRequest(`/api/admin/config/locations/${locationId}/closures`, {
        method: 'POST',
        body: {
          startsAt: new Date(closureForm.startsAt).toISOString(),
          endsAt: new Date(closureForm.endsAt).toISOString(),
          reason: closureForm.reason,
        },
      });
      notify('Temporary closure scheduled; overlapping bookings are blocked.', 'success');
      setClosureForm({ startsAt: '', endsAt: '', reason: '' });
      await loadLocationConfig(locationId);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to schedule closure.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const removeClosure = async (id: number) => {
    setBusy(`closure-${id}`);
    try {
      await apiRequest(`/api/admin/config/closures/${id}`, { method: 'DELETE' });
      notify('Closure removed.', 'success');
      await loadLocationConfig(locationId);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to remove closure.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const addZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!locationId) return;
    setBusy('zone');
    try {
      await apiRequest(`/api/admin/config/locations/${locationId}/zones`, {
        method: 'POST',
        body: zoneForm,
      });
      notify('Zone / floor created.', 'success');
      setZoneForm({ name: '', floor: '' });
      await loadLocationConfig(locationId);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to create zone.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const updateZone = async (row: ZoneRow, patch: { name?: string; floor?: string }) => {
    setBusy(`zone-${row.id}`);
    try {
      await apiRequest(`/api/admin/config/zones/${row.id}`, { method: 'PATCH', body: patch });
      notify('Zone updated.', 'success');
      await loadLocationConfig(locationId);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to update zone.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const assignCategory = async (slot: SlotRow, categoryId: string) => {
    setBusy(`slot-${slot.id}`);
    try {
      await apiRequest(`/api/admin/config/slots/${slot.id}`, {
        method: 'PATCH',
        body: { categoryId: categoryId ? Number(categoryId) : null },
      });
      notify(`Slot ${slot.slotCode} category updated.`, 'success');
      await loadLocationConfig(locationId);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to update slot.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <SectionHeader
        subtitle="Slot categories, capacity, opening hours, temporary closures, zones and floors."
        action={
          <ActionButton
            size="sm"
            variant="secondary"
            onClick={() => {
              void loadCategories();
              void loadLocationConfig(locationId);
            }}
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </ActionButton>
        }
      />

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <Tag className="w-4 h-4 text-[#1CD4C6]" /> Slot categories
        </h2>
        <SurfaceCard className="slotix-panel p-4 space-y-3">
          <form onSubmit={createCategory} className="grid gap-2 lg:grid-cols-6">
            <input
              className={inputClass}
              placeholder="Code (e.g. TWO-W)"
              value={categoryForm.code}
              onChange={(e) => setCategoryForm({ ...categoryForm, code: e.target.value })}
              required
            />
            <input
              className={inputClass}
              placeholder="Name"
              value={categoryForm.name}
              onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })}
              required
            />
            <select
              className={inputClass}
              value={categoryForm.vehicleType}
              onChange={(e) => setCategoryForm({ ...categoryForm, vehicleType: e.target.value })}
            >
              <option value="car">Four wheeler (car)</option>
              <option value="suv">Four wheeler (SUV)</option>
              <option value="motorcycle">Two wheeler</option>
              <option value="any">Any vehicle</option>
            </select>
            <input
              className={inputClass}
              placeholder="Hourly rate"
              type="number"
              step="0.5"
              min="0"
              value={categoryForm.rate}
              onChange={(e) => setCategoryForm({ ...categoryForm, rate: e.target.value })}
              required
            />
            <input
              className={inputClass}
              placeholder="Capacity (0 = unlimited)"
              type="number"
              min="0"
              value={categoryForm.capacity}
              onChange={(e) => setCategoryForm({ ...categoryForm, capacity: e.target.value })}
            />
            <ActionButton type="submit" size="sm" disabled={busy === 'category'}>
              <Plus className="w-3.5 h-3.5" /> Add category
            </ActionButton>
            <input
              className={`${inputClass} lg:col-span-6`}
              placeholder="Description (e.g. Reserved / Accessible parking rules)"
              value={categoryForm.description}
              onChange={(e) => setCategoryForm({ ...categoryForm, description: e.target.value })}
            />
          </form>

          {categories.length === 0 ? (
            <p className="text-xs text-[#8B9BA3]">
              No categories yet. Create Two Wheeler, Four Wheeler, Reserved or Accessible Parking
              categories, then link slots to them below.
            </p>
          ) : (
            <div className="space-y-2">
              {categories.map((category) => (
                <div
                  key={category.id}
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-[#222A2E] bg-[#111A1E] p-3"
                >
                  <span className="font-mono text-[11px] text-[#1CD4C6]">{category.code}</span>
                  <span className="text-xs font-medium text-[#F2F6F8]">{category.name}</span>
                  <span className="text-[11px] text-[#8B9BA3]">
                    {category.vehicleType} · ${(category.hourlyRateCents / 100).toFixed(2)}/hr ·
                    capacity {category.capacity || 'unlimited'} · {category.linkedSlots} slot(s)
                  </span>
                  <span
                    className={`ml-auto rounded-full border px-2 py-0.5 text-[11px] ${
                      category.isActive
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : 'border-[#32383B] bg-[#162228] text-[#8B9BA3]'
                    }`}
                  >
                    {category.isActive ? 'active' : 'inactive'}
                  </span>
                  <ActionButton
                    size="sm"
                    variant={category.isActive ? 'danger' : 'secondary'}
                    disabled={busy === `cat-${category.id}`}
                    onClick={() =>
                      void updateCategory(category, { isActive: !category.isActive })
                    }
                  >
                    {category.isActive ? 'Deactivate' : 'Activate'}
                  </ActionButton>
                </div>
              ))}
            </div>
          )}
        </SurfaceCard>
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#DCE6E9]">
          <Building2 className="w-4 h-4 text-[#1CD4C6]" /> Facility hours, closures, zones
        </h2>
        <SurfaceCard className="slotix-panel p-4 space-y-4">
          <select
            className={`${inputClass} max-w-md`}
            value={locationId}
            onChange={(e) => setLocationId(e.target.value)}
          >
            <option value="">Select a parking facility…</option>
            {locations.map((location) => (
              <option key={location.id} value={location.id}>
                {location.name} ({location.code})
              </option>
            ))}
          </select>

          {locationId && (
            <>
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#DCE6E9]">Opening &amp; closing hours</h3>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {hours.map((row, index) => (
                    <div
                      key={row.dayOfWeek}
                      className="rounded-lg border border-[#222A2E] bg-[#111A1E] p-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-medium text-[#DCE6E9]">
                          {DAY_NAMES[row.dayOfWeek]}
                        </span>
                        <label className="flex items-center gap-1 text-[11px] text-[#8B9BA3]">
                          <input
                            type="checkbox"
                            checked={row.isClosed}
                            onChange={(e) => {
                              const next = [...hours];
                              next[index] = { ...row, isClosed: e.target.checked };
                              setHours(next);
                            }}
                          />
                          Closed
                        </label>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="time"
                          className={inputClass}
                          value={row.openTime}
                          disabled={row.isClosed}
                          onChange={(e) => {
                            const next = [...hours];
                            next[index] = { ...row, openTime: e.target.value };
                            setHours(next);
                          }}
                        />
                        <input
                          type="time"
                          className={inputClass}
                          value={row.closeTime}
                          disabled={row.isClosed}
                          onChange={(e) => {
                            const next = [...hours];
                            next[index] = { ...row, closeTime: e.target.value };
                            setHours(next);
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
                <ActionButton size="sm" onClick={() => void saveHours()} disabled={busy === 'hours'}>
                  Save operating hours
                </ActionButton>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="space-y-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#DCE6E9]">
                    <CalendarOff className="w-3.5 h-3.5 text-amber-400" /> Temporary closures
                  </h3>
                  <form onSubmit={addClosure} className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="datetime-local"
                        className={inputClass}
                        value={closureForm.startsAt}
                        onChange={(e) =>
                          setClosureForm({ ...closureForm, startsAt: e.target.value })
                        }
                        required
                      />
                      <input
                        type="datetime-local"
                        className={inputClass}
                        value={closureForm.endsAt}
                        onChange={(e) => setClosureForm({ ...closureForm, endsAt: e.target.value })}
                        required
                      />
                    </div>
                    <input
                      className={inputClass}
                      placeholder="Reason (maintenance, event…)"
                      value={closureForm.reason}
                      onChange={(e) => setClosureForm({ ...closureForm, reason: e.target.value })}
                    />
                    <ActionButton type="submit" size="sm" variant="secondary" disabled={busy === 'closure'}>
                      Schedule closure
                    </ActionButton>
                  </form>
                  {closures.length === 0 ? (
                    <p className="text-[11px] text-[#8B9BA3]">No temporary closures scheduled.</p>
                  ) : (
                    <ul className="space-y-1">
                      {closures.map((closure) => (
                        <li
                          key={closure.id}
                          className="flex items-center gap-2 rounded-lg border border-[#222A2E] bg-[#111A1E] p-2 text-[11px]"
                        >
                          <span className="text-[#DCE6E9]">
                            {formatDateTime(closure.startsAt)} → {formatDateTime(closure.endsAt)}
                          </span>
                          <span className="text-[#8B9BA3]">{closure.reason}</span>
                          <button
                            type="button"
                            onClick={() => void removeClosure(closure.id)}
                            disabled={busy === `closure-${closure.id}`}
                            className="ml-auto text-rose-300 cursor-pointer"
                          >
                            Remove
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2">
                  <h3 className="flex items-center gap-1.5 text-xs font-semibold text-[#DCE6E9]">
                    <Layers className="w-3.5 h-3.5 text-[#1CD4C6]" /> Zones &amp; floors
                  </h3>
                  <form onSubmit={addZone} className="grid grid-cols-3 gap-2">
                    <input
                      className={inputClass}
                      placeholder="Zone name"
                      value={zoneForm.name}
                      onChange={(e) => setZoneForm({ ...zoneForm, name: e.target.value })}
                      required
                    />
                    <input
                      className={inputClass}
                      placeholder="Floor"
                      value={zoneForm.floor}
                      onChange={(e) => setZoneForm({ ...zoneForm, floor: e.target.value })}
                      required
                    />
                    <ActionButton type="submit" size="sm" variant="secondary" disabled={busy === 'zone'}>
                      Add zone
                    </ActionButton>
                  </form>
                  <ul className="space-y-1">
                    {zones.map((zone) => (
                      <li
                        key={zone.id}
                        className="rounded-lg border border-[#222A2E] bg-[#111A1E] p-2 text-[11px]"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-[#DCE6E9]">{zone.name}</span>
                          <span className="text-[#8B9BA3]">
                            {zone.floor} · {zone.totalSlots} slots · {zone.availableSlots} available
                          </span>
                          <button
                            type="button"
                            className="ml-auto text-[#1CD4C6] cursor-pointer"
                            onClick={() => {
                              const floor = window.prompt('New floor label', zone.floor);
                              if (floor) void updateZone(zone, { floor });
                            }}
                          >
                            Edit floor
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-[#DCE6E9]">
                  Slot category assignment ({slots.length} slots)
                </h3>
                {slots.length === 0 ? (
                  <p className="text-[11px] text-[#8B9BA3]">This facility has no slots yet.</p>
                ) : (
                  <div className="max-h-64 overflow-y-auto space-y-1 pr-1">
                    {slots.map((slot) => (
                      <div
                        key={slot.id}
                        className="flex items-center gap-2 rounded-lg border border-[#222A2E] bg-[#111A1E] px-2.5 py-1.5 text-[11px]"
                      >
                        <span className="font-mono text-[#1CD4C6] w-20">{slot.slotCode}</span>
                        <span className="text-[#8B9BA3] w-20">{slot.vehicleType}</span>
                        <span className="text-[#8B9BA3] w-24">{slot.operationalStatus}</span>
                        <select
                          className={`${inputClass} max-w-[220px]`}
                          value={slot.categoryId ? String(slot.categoryId) : ''}
                          onChange={(e) => void assignCategory(slot, e.target.value)}
                          disabled={busy === `slot-${slot.id}`}
                        >
                          <option value="">No category</option>
                          {categories.map((category) => (
                            <option key={category.id} value={category.id}>
                              {category.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </SurfaceCard>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Notification settings + backup & recovery
// ---------------------------------------------------------------------------

interface NotificationSettingRow {
  key: string;
  label: string;
  enabled: boolean;
  description: string;
}

interface BackupRow {
  id: number;
  status: string;
  fileName: string | null;
  sizeBytes: number | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  downloadable: boolean;
}

export function AdminSystemPanel() {
  const { notify } = useToast();
  const [settings, setSettings] = useState<NotificationSettingRow[]>([]);
  const [backups, setBackups] = useState<BackupRow[]>([]);
  const [pgDumpAvailable, setPgDumpAvailable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsRes, backupRes] = await Promise.all([
        apiRequest<{ settings: NotificationSettingRow[] }>(
          '/api/admin/config/notification-settings'
        ),
        apiRequest<{ backups: BackupRow[]; pgDumpAvailable: boolean }>(
          '/api/admin/config/backups'
        ),
      ]);
      setSettings(settingsRes.settings);
      setBackups(backupRes.backups);
      setPgDumpAvailable(backupRes.pgDumpAvailable);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load system settings.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (row: NotificationSettingRow) => {
    setBusy(row.key);
    try {
      await apiRequest(`/api/admin/config/notification-settings/${row.key}`, {
        method: 'PATCH',
        body: { enabled: !row.enabled },
      });
      notify(`${row.label} notifications ${row.enabled ? 'disabled' : 'enabled'}.`, 'success');
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to update setting.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const runBackup = async () => {
    setBusy('backup');
    try {
      const res = await apiRequest<{
        backup?: { status?: string; sizeBytes?: number | null; fileName?: string | null };
      }>('/api/admin/config/backups', { method: 'POST' });
      const record = res?.backup;
      // Only claim success when the server confirms a completed, non-empty dump.
      if (!record || record.status !== 'completed' || !record.sizeBytes) {
        notify('Backup did not complete — no verified dump file was produced.', 'error');
        await load();
        return;
      }
      notify(
        `Backup verified on disk (${(record.sizeBytes / 1024 / 1024).toFixed(2)} MB).`,
        'success'
      );
      await load();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Backup failed.', 'error');
      await load();
    } finally {
      setBusy(null);
    }
  };

  const completed = backups.filter((row) => row.status === 'completed');
  const lastBackup = completed[0] ?? null;

  return (
    <div className="space-y-5">
      <SectionHeader
        subtitle="System-wide notification categories and real database backup history."
        action={
          <ActionButton size="sm" variant="secondary" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </ActionButton>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <StatTile label="Backups completed" value={completed.length} accent="turquoise" />
        <StatTile
          label="Last completed backup"
          value={lastBackup ? formatDateTime(lastBackup.completedAt) : '—'}
        />
        <StatTile
          label="Last size"
          value={lastBackup ? `${((lastBackup.sizeBytes || 0) / 1024 / 1024).toFixed(2)} MB` : '—'}
        />
        <StatTile
          label="pg_dump tool"
          value={pgDumpAvailable === null ? 'checking' : pgDumpAvailable ? 'available' : 'missing'}
          accent={pgDumpAvailable ? 'default' : 'rose'}
        />
      </div>

      <SurfaceCard className="slotix-panel p-5 space-y-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F2F6F8]">
          <DatabaseBackup className="w-4 h-4 text-[#1CD4C6]" /> Backup &amp; recovery
        </h2>
        <p className="text-xs text-[#8B9BA3]">
          Backups run <span className="font-mono text-[#DCE6E9]">pg_dump</span> against the
          configured database and are only marked completed after a non-empty file is confirmed on
          disk. Restores are intentionally manual and destructive, so they are never triggered from
          this console.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton size="sm" onClick={() => void runBackup()} disabled={busy === 'backup'}>
            {busy === 'backup' ? 'Running pg_dump…' : 'Create backup now'}
          </ActionButton>
          {pgDumpAvailable === false && (
            <span className="text-[11px] text-rose-300">
              pg_dump is not installed on this machine — install PostgreSQL client tools to enable
              real backups.
            </span>
          )}
        </div>

        {backups.length === 0 ? (
          <p className="text-xs text-[#8B9BA3]">No backup operations recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[700px]">
              <thead className="text-[#8B9BA3] border-b border-[#222A2E]">
                <tr>
                  <th className="text-left p-2 font-medium">Started</th>
                  <th className="text-left p-2 font-medium">Status</th>
                  <th className="text-left p-2 font-medium">File</th>
                  <th className="text-left p-2 font-medium">Size</th>
                  <th className="text-left p-2 font-medium">Detail</th>
                  <th className="text-right p-2 font-medium">Download</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((row) => (
                  <tr key={row.id} className="border-b border-[#162228]">
                    <td className="p-2 text-[#DCE6E9]">{formatDateTime(row.startedAt)}</td>
                    <td className="p-2">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] ${
                          row.status === 'completed'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : row.status === 'failed'
                              ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                              : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="p-2 font-mono text-[11px] text-[#8B9BA3]">{row.fileName}</td>
                    <td className="p-2 text-[#8B9BA3]">
                      {row.sizeBytes ? `${(row.sizeBytes / 1024 / 1024).toFixed(2)} MB` : '—'}
                    </td>
                    <td className="p-2 text-[#8B9BA3] max-w-[280px]">{row.errorMessage || '—'}</td>
                    <td className="p-2 text-right">
                      {row.downloadable ? (
                        <a
                          href={`/api/admin/config/backups/${row.id}/download`}
                          className="text-[#1CD4C6]"
                        >
                          Download
                        </a>
                      ) : (
                        <span className="text-[#57605F]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SurfaceCard>

      <SurfaceCard className="slotix-panel p-5 space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F2F6F8]">
          <ShieldCheck className="w-4 h-4 text-[#1CD4C6]" /> Notification settings
        </h2>
        <p className="text-xs text-[#8B9BA3]">
          These switches apply system-wide to every role. Disabled categories stop writing new
          in-app notifications immediately.
        </p>
        {settings.length === 0 ? (
          <p className="text-xs text-[#8B9BA3]">
            {loading ? 'Loading notification settings…' : 'No notification settings found.'}
          </p>
        ) : (
          <ul className="space-y-2">
            {settings.map((row) => (
              <li
                key={row.key}
                className="flex flex-wrap items-center gap-3 rounded-lg border border-[#222A2E] bg-[#111A1E] p-3"
              >
                <span className="text-xs font-medium text-[#F2F6F8]">{row.label}</span>
                <span className="text-[11px] text-[#8B9BA3]">{row.description}</span>
                <span
                  className={`ml-auto rounded-full border px-2 py-0.5 text-[11px] ${
                    row.enabled
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-[#32383B] bg-[#162228] text-[#8B9BA3]'
                  }`}
                >
                  {row.enabled ? 'enabled' : 'disabled'}
                </span>
                <ActionButton
                  size="sm"
                  variant={row.enabled ? 'danger' : 'secondary'}
                  disabled={busy === row.key}
                  onClick={() => void toggle(row)}
                >
                  {row.enabled ? 'Disable' : 'Enable'}
                </ActionButton>
              </li>
            ))}
          </ul>
        )}
      </SurfaceCard>
    </div>
  );
}

// ---------------------------------------------------------------------------
// User provisioning, blocking and account history
// ---------------------------------------------------------------------------

export function AdminUserControls({
  users,
  onMutated,
}: {
  users: Array<{ id: number; fullName: string; email: string; role: string; status: string }>;
  onMutated: () => void;
}) {
  const { notify } = useToast();
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    role: 'normal_user',
    password: '',
    username: '',
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [history, setHistory] = useState<{
    userId: number;
    rows: Array<{ id: number; action: string; actorEmail: string; createdAt: string }>;
    lastLoginAt: string | null;
  } | null>(null);

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('create');
    try {
      await apiRequest('/api/admin/config/users', {
        method: 'POST',
        body: { ...form, username: form.username || undefined },
      });
      notify('User account created with local sign-in credentials.', 'success');
      setForm({ fullName: '', email: '', phone: '', role: 'normal_user', password: '', username: '' });
      onMutated();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to create user.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const blockUser = async (id: number) => {
    const reason = window.prompt('Reason for blocking this account');
    if (reason === null) return;
    setBusy(`block-${id}`);
    try {
      await apiRequest(`/api/admin/config/users/${id}/block`, {
        method: 'POST',
        body: { reason },
      });
      notify('Account blocked. The user can no longer access protected functionality.', 'success');
      onMutated();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to block account.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const unblockUser = async (id: number) => {
    setBusy(`unblock-${id}`);
    try {
      await apiRequest(`/api/admin/config/users/${id}/unblock`, { method: 'POST' });
      notify('Account restored to active.', 'success');
      onMutated();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to unblock account.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const showHistory = async (id: number) => {
    setBusy(`history-${id}`);
    try {
      const res = await apiRequest<{
        history: Array<{ id: number; action: string; actorEmail: string; createdAt: string }>;
        credential: { lastLoginAt: string | null } | null;
      }>(`/api/admin/config/users/${id}/history`);
      setHistory({
        userId: id,
        rows: res.history,
        lastLoginAt: res.credential?.lastLoginAt ?? null,
      });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Unable to load account history.', 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <SurfaceCard className="slotix-panel p-4 space-y-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-[#F2F6F8]">
          <UserPlus className="w-4 h-4 text-[#1CD4C6]" /> Provision a new account
        </h2>
        <form onSubmit={createUser} className="grid gap-2 lg:grid-cols-6">
          <input
            className={inputClass}
            placeholder="Full name"
            value={form.fullName}
            onChange={(e) => setForm({ ...form, fullName: e.target.value })}
            required
          />
          <input
            className={inputClass}
            placeholder="Email"
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            required
          />
          <input
            className={inputClass}
            placeholder="Username (optional)"
            value={form.username}
            onChange={(e) => setForm({ ...form, username: e.target.value })}
          />
          <input
            className={inputClass}
            placeholder="Phone"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
          <select
            className={inputClass}
            value={form.role}
            onChange={(e) => setForm({ ...form, role: e.target.value })}
          >
            <option value="normal_user">Normal user</option>
            <option value="parking_manager">Parking manager</option>
            <option value="admin">Admin</option>
          </select>
          <input
            className={inputClass}
            placeholder="Temporary password (min 8)"
            type="password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            required
            minLength={8}
          />
          <div className="lg:col-span-6">
            <ActionButton type="submit" size="sm" disabled={busy === 'create'}>
              Create user
            </ActionButton>
            <span className="ml-3 text-[11px] text-[#8B9BA3]">
              Passwords are stored as scrypt hashes; share the temporary password directly with the
              user.
            </span>
          </div>
        </form>
      </SurfaceCard>

      <SurfaceCard className="slotix-panel p-4 space-y-2">
        <h3 className="flex items-center gap-2 text-xs font-semibold text-[#DCE6E9]">
          <ShieldBan className="w-3.5 h-3.5 text-rose-400" /> Block, restore &amp; account history
        </h3>
        <div className="max-h-72 overflow-y-auto space-y-1 pr-1">
          {users.map((user) => (
            <div
              key={user.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-[#222A2E] bg-[#111A1E] px-2.5 py-2 text-[11px]"
            >
              <span className="text-[#DCE6E9] font-medium">{user.fullName}</span>
              <span className="text-[#8B9BA3]">{user.email}</span>
              <span className="text-[#1CD4C6]">{user.role.replace('_', ' ')}</span>
              <span
                className={`rounded-full border px-2 py-0.5 ${
                  user.status === 'active'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                }`}
              >
                {user.status}
              </span>
              <div className="ml-auto flex gap-2">
                <button
                  type="button"
                  onClick={() => void showHistory(user.id)}
                  disabled={busy === `history-${user.id}`}
                  className="text-[#1CD4C6] cursor-pointer"
                >
                  History
                </button>
                {user.status === 'active' ? (
                  <button
                    type="button"
                    onClick={() => void blockUser(user.id)}
                    disabled={busy === `block-${user.id}`}
                    className="text-rose-300 cursor-pointer"
                  >
                    Block
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void unblockUser(user.id)}
                    disabled={busy === `unblock-${user.id}`}
                    className="text-emerald-300 cursor-pointer"
                  >
                    Unblock
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
        {history && (
          <div className="rounded-lg border border-[#222A2E] bg-[#111A1E] p-3 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-[#DCE6E9] font-medium">
                Account history · user #{history.userId}
              </span>
              <button
                type="button"
                className="text-[#8B9BA3] cursor-pointer"
                onClick={() => setHistory(null)}
              >
                Close
              </button>
            </div>
            <p className="text-[#8B9BA3] mt-1">
              Last local sign-in: {history.lastLoginAt ? formatDateTime(history.lastLoginAt) : 'never'}
            </p>
            {history.rows.length === 0 ? (
              <p className="text-[#8B9BA3]">No recorded admin actions.</p>
            ) : (
              <ul className="mt-1 space-y-0.5 max-h-32 overflow-y-auto">
                {history.rows.map((row) => (
                  <li key={row.id} className="text-[#8B9BA3]">
                    {row.action.replace(/_/g, ' ')} · {row.actorEmail} ·{' '}
                    {formatDateTime(row.createdAt)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </SurfaceCard>
    </div>
  );
}
