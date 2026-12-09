import React, { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Building2,
  CreditCard,
  DatabaseBackup,
  HelpCircle,
  LayoutDashboard,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Tag,
  Trash2,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useToast } from '../../components/Toast';
import { SkeletonBlock } from '../../components/ui/SlotixUI';
import {
  AuditLogEntry,
  PaymentRecord,
  SupportReport,
  SystemSetting,
  UserProfile,
} from '../../types/slotix';
import { formatCurrency, formatDateTime } from '../../utils/format';
import {
  AdminParkingConfigPanel,
  AdminSystemPanel,
  AdminUserControls,
} from './AdminConfigPanels';
import { AdminDashboardPanels } from '../dashboards/AdminDashboardPanels';

export type AdminSection =
  | 'dashboard'
  | 'users'
  | 'managers'
  | 'infrastructure'
  | 'finance'
  | 'security'
  | 'support'
  | 'categories'
  | 'system';

interface AdminDashboardData {
  kpis: {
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
  };
  facilityPerformance: Array<{
    id: number;
    code: string;
    name: string;
    status: string;
    totalSlots: number;
    availableSlots: number;
    occupiedSlots: number;
    bookingsCount: number;
    revenueDollars: number;
  }>;
  integrationHealth?: {
    databaseConnected: boolean;
    googleMapsConfigured: boolean;
    localAnprWorkerRunning?: boolean;
    paymentSigningConfigured: boolean;
    qrSigningConfigured?: boolean;
    razorpayConfigured?: boolean;
    razorpayMode?: string;
    razorpayWebhookConfigured?: boolean;
    missingRequiredForProduction?: string[];
  };
}

interface FacilityConfigData {
  location: AdminLocationRow;
  zones: Array<{ id: number; name: string; floor: string }>;
  slots: Array<{
    id: number;
    zoneId: number;
    slotCode: string;
    vehicleType: string;
    operationalStatus: string;
  }>;
  cameras: Array<{
    id: number;
    sourceCameraId: string;
    zoneId: number | null;
    name: string;
    protocol: string;
    status: string;
  }>;
}

interface AdminLocationRow {
  id: number;
  code: string;
  name: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  hourlyRateCents: number;
  openingHours: string;
  status: string;
  totalSlots: number;
  availableSlots: number;
  cameraCount: number;
  isDemoData: boolean;
}

interface ManagerAssignmentRow {
  id: number;
  managerProfileId: number;
  locationId: number;
  managerName: string;
  managerEmail: string;
  managerRole: string;
  locationName: string;
  locationCode: string;
}

interface AdminWorkspaceProps {
  activeSection?: AdminSection;
  onDataMutated: () => void;
  onSelectSection?: (section: AdminSection) => void;
}

function isConfidenceKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.includes('confidence') || lower.includes('threshold');
}

function isMinuteKey(key: string): boolean {
  const lower = key.toLowerCase();
  return lower.includes('minute') || lower.includes('grace') || lower.includes('window');
}

function formatSettingTitle(key: string): string {
  return key
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function AdminWorkspace({
  activeSection = 'dashboard',
  onDataMutated,
  onSelectSection,
}: AdminWorkspaceProps) {
  const { notify } = useToast();
  const section: AdminSection = activeSection;
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<AdminDashboardData | null>(null);
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [managerCandidates, setManagerCandidates] = useState<UserProfile[]>([]);
  const [assignments, setAssignments] = useState<ManagerAssignmentRow[]>([]);
  const [locations, setLocations] = useState<AdminLocationRow[]>([]);
  const [financeSummary, setFinanceSummary] = useState({
    verifiedGrossCents: 0,
    refundedCents: 0,
    pendingCents: 0,
    totalTransactions: 0,
  });
  const [transactions, setTransactions] = useState<PaymentRecord[]>([]);
  const [settings, setSettings] = useState<SystemSetting[]>([]);
  const [settingDrafts, setSettingDrafts] = useState<Record<string, string>>({});
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [supportReports, setSupportReports] = useState<SupportReport[]>([]);
  const [feedback, setFeedback] = useState<Array<{ id: number; rating: number; comment: string; createdAt: string; bookingRef?: string; customerName?: string; locationName?: string }>>([]);
  const [resolutionDrafts, setResolutionDrafts] = useState<Record<number, string>>({});

  // Manager assignment form
  const [assignManagerId, setAssignManagerId] = useState('');
  const [assignLocationId, setAssignLocationId] = useState('');

  // New Parking Facility form (NO EV charging fields per scope exclusion)
  const [newLocCode, setNewLocCode] = useState('');
  const [newLocName, setNewLocName] = useState('');
  const [newLocAddress, setNewLocAddress] = useState('');
  const [newLocCity, setNewLocCity] = useState('San Francisco');
  const [newLocLat, setNewLocLat] = useState('37.7865');
  const [newLocLng, setNewLocLng] = useState('-122.4021');
  const [newLocRateRupees, setNewLocRateRupees] = useState('600');
  const [newLocSlots, setNewLocSlots] = useState('10');

  // Edit Existing Parking Facility modal state
  const [editingLoc, setEditingLoc] = useState<AdminLocationRow | null>(null);
  const [editLocName, setEditLocName] = useState('');
  const [editLocAddress, setEditLocAddress] = useState('');
  const [editLocCity, setEditLocCity] = useState('');
  const [editLocLat, setEditLocLat] = useState('');
  const [editLocLng, setEditLocLng] = useState('');
  const [editLocRateRupees, setEditLocRateRupees] = useState('');
  const [editLocHours, setEditLocHours] = useState('24/7');
  const [editLocIsDemo, setEditLocIsDemo] = useState(false);

  // Configure Facility Zones, Slots & Cameras modal state
  const [configLoc, setConfigLoc] = useState<AdminLocationRow | null>(null);
  const [facilityConfig, setFacilityConfig] = useState<FacilityConfigData | null>(null);
  const [loadingConfig, setLoadingConfig] = useState(false);
  const [newZoneName, setNewZoneName] = useState('');
  const [newZoneFloor, setNewZoneFloor] = useState('Level 2');
  const [newSlotZoneId, setNewSlotZoneId] = useState('');
  const [newSlotCode, setNewSlotCode] = useState('');
  const [newSlotVehicleType, setNewSlotVehicleType] = useState<'car' | 'suv' | 'motorcycle'>('car');
  const [newCamId, setNewCamId] = useState('');
  const [newCamName, setNewCamName] = useState('');
  const [newCamProtocol, setNewCamProtocol] = useState<'ONVIF' | 'RTSP' | 'HTTP'>('ONVIF');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [dash, uRes, mRes, lRes, fRes, sRes, supRes, fbRes] = await Promise.all([
        apiRequest<AdminDashboardData>('/api/admin/dashboard'),
        apiRequest<{ users: UserProfile[] }>('/api/admin/users'),
        apiRequest<{
          candidates: UserProfile[];
          locations: AdminLocationRow[];
          assignments: ManagerAssignmentRow[];
        }>('/api/admin/managers'),
        apiRequest<{ locations: AdminLocationRow[] }>('/api/admin/locations'),
        apiRequest<{
          summary: {
            verifiedGrossCents: number;
            refundedCents: number;
            pendingCents: number;
            totalTransactions: number;
          };
          transactions: PaymentRecord[];
        }>('/api/admin/finance'),
        apiRequest<{ settings: SystemSetting[]; auditLogs: AuditLogEntry[] }>('/api/admin/security'),
        apiRequest<{ reports: SupportReport[] }>('/api/admin/support-reports'),
        apiRequest<{ feedback: Array<{ id: number; rating: number; comment: string; createdAt: string; bookingRef?: string; customerName?: string; locationName?: string }> }>('/api/admin/feedback'),
      ]);

      setDashboard(dash);
      setUsers(uRes.users);
      setManagerCandidates(mRes.candidates);
      setAssignments(mRes.assignments);
      setLocations(lRes.locations);
      setFinanceSummary(fRes.summary);
      setTransactions(fRes.transactions);
      setSettings(sRes.settings);
      setAuditLogs(sRes.auditLogs);
      setSupportReports(supRes.reports);
      setFeedback(fbRes.feedback || []);

      const drafts: Record<string, string> = {};
      for (const s of sRes.settings) drafts[s.key] = s.value;
      setSettingDrafts(drafts);

      const resDrafts: Record<number, string> = {};
      for (const r of supRes.reports) resDrafts[r.id] = r.resolutionNotes || '';
      setResolutionDrafts(resDrafts);

      if (mRes.candidates.length > 0) {
        setAssignManagerId((prev) => prev || String(mRes.candidates[0].id));
      }
      if (lRes.locations.length > 0) {
        setAssignLocationId((prev) => prev || String(lRes.locations[0].id));
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to load admin console.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleUpdateUser = async (
    userId: number,
    patch: { role?: string; status?: string }
  ) => {
    setBusyKey(`user-${userId}`);
    try {
      await apiRequest(`/api/admin/users/${userId}`, { method: 'PATCH', body: patch });
      notify('User account updated and logged.', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update user.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAssignManager = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignManagerId || !assignLocationId) return;
    setBusyKey('assign-mgr');
    try {
      await apiRequest('/api/admin/managers/assignments', {
        method: 'POST',
        body: {
          managerProfileId: Number(assignManagerId),
          locationId: Number(assignLocationId),
        },
      });
      notify('Manager assigned to facility.', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Assignment failed.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeAssignment = async (id: number) => {
    setBusyKey(`revoke-${id}`);
    try {
      await apiRequest(`/api/admin/managers/assignments/${id}`, { method: 'DELETE' });
      notify('Facility assignment revoked.', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to revoke assignment.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey('create-loc');
    try {
      await apiRequest('/api/admin/locations', {
        method: 'POST',
        body: {
          code: newLocCode,
          name: newLocName,
          address: newLocAddress,
          city: newLocCity,
          latitude: Number(newLocLat),
          longitude: Number(newLocLng),
          hourlyRateCents: Math.round(Number(newLocRateRupees) * 100),
          openingHours: '24/7',
          isOpen247: true,
          status: 'active',
          supportedVehicleTypes: ['car', 'suv', 'motorcycle'],
          initialSlotCount: Number(newLocSlots),
          isDemoData: false,
        },
      });
      setNewLocCode('');
      setNewLocName('');
      setNewLocAddress('');
      notify('New parking facility & slots provisioned in PostgreSQL.', 'success');
      await loadAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create facility.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateLocationStatus = async (locId: number, status: string) => {
    setBusyKey(`loc-st-${locId}`);
    try {
      await apiRequest(`/api/admin/locations/${locId}`, {
        method: 'PATCH',
        body: { status },
      });
      notify(`Facility status changed to ${status}.`, 'success');
      await loadAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update facility.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const openEditLocation = (loc: AdminLocationRow) => {
    setEditingLoc(loc);
    setEditLocName(loc.name);
    setEditLocAddress(loc.address);
    setEditLocCity(loc.city);
    setEditLocLat(String(loc.latitude));
    setEditLocLng(String(loc.longitude));
    setEditLocRateRupees((loc.hourlyRateCents / 100).toFixed(2));
    setEditLocHours(loc.openingHours || '24/7');
    setEditLocIsDemo(Boolean(loc.isDemoData));
  };

  const handleSaveEditedLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLoc) return;
    setBusyKey(`edit-loc-${editingLoc.id}`);
    try {
      await apiRequest(`/api/admin/locations/${editingLoc.id}`, {
        method: 'PATCH',
        body: {
          name: editLocName,
          address: editLocAddress,
          city: editLocCity,
          latitude: Number(editLocLat),
          longitude: Number(editLocLng),
          hourlyRateCents: Math.round(Number(editLocRateRupees) * 100),
          openingHours: editLocHours,
          // Never allow converting seeded demo records into operational facilities by relabeling
          ...(editingLoc.isDemoData ? {} : { isDemoData: editLocIsDemo }),
        },
      });
      notify(`Saved updates for ${editLocName} in Cloud SQL.`, 'success');
      setEditingLoc(null);
      await loadAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save facility changes.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const loadFacilityConfig = useCallback(
    async (locId: number) => {
      setLoadingConfig(true);
      try {
        const data = await apiRequest<FacilityConfigData>(`/api/admin/locations/${locId}/config`);
        setFacilityConfig(data);
        if (data.zones.length > 0) {
          setNewSlotZoneId((prev) => prev || String(data.zones[0].id));
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Unable to load facility configuration.', 'error');
      } finally {
        setLoadingConfig(false);
      }
    },
    [notify]
  );

  const openConfigureLocation = (loc: AdminLocationRow) => {
    setConfigLoc(loc);
    setFacilityConfig(null);
    setNewZoneName('');
    setNewSlotCode('');
    setNewCamId('');
    setNewCamName('');
    setNewSlotZoneId('');
    void loadFacilityConfig(loc.id);
  };

  const handleAddZone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configLoc) return;
    setBusyKey('add-zone');
    try {
      await apiRequest(`/api/admin/locations/${configLoc.id}/zones`, {
        method: 'POST',
        body: { name: newZoneName, floor: newZoneFloor },
      });
      setNewZoneName('');
      notify('Parking zone created in Cloud SQL.', 'success');
      await loadFacilityConfig(configLoc.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create zone.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configLoc || !newSlotZoneId) return;
    setBusyKey('add-slot');
    try {
      await apiRequest(`/api/admin/locations/${configLoc.id}/slots`, {
        method: 'POST',
        body: {
          zoneId: Number(newSlotZoneId),
          slotCode: newSlotCode,
          vehicleType: newSlotVehicleType,
          operationalStatus: 'available',
        },
      });
      setNewSlotCode('');
      notify('Parking slot created in Cloud SQL.', 'success');
      await loadFacilityConfig(configLoc.id);
      await loadAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to create slot.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddCamera = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configLoc) return;
    setBusyKey('add-cam');
    try {
      await apiRequest(`/api/admin/locations/${configLoc.id}/cameras`, {
        method: 'POST',
        body: {
          sourceCameraId: newCamId,
          zoneId: newSlotZoneId ? Number(newSlotZoneId) : null,
          name: newCamName,
          protocol: newCamProtocol,
          status: 'unconfigured',
        },
      });
      setNewCamId('');
      setNewCamName('');
      notify('Facility camera registered in Cloud SQL.', 'success');
      await loadFacilityConfig(configLoc.id);
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to register camera.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveSetting = async (key: string) => {
    setBusyKey(`setting-${key}`);
    try {
      await apiRequest(`/api/admin/settings/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        body: { value: settingDrafts[key] },
      });
      notify(`Policy "${formatSettingTitle(key)}" updated.`, 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save setting.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveAllDirtySettings = async () => {
    const dirty = settings.filter((s) => (settingDrafts[s.key] ?? s.value) !== s.value);
    if (dirty.length === 0) {
      notify('All system policies are already up to date.', 'info');
      return;
    }
    setBusyKey('save-all-settings');
    try {
      await Promise.all(
        dirty.map((s) =>
          apiRequest(`/api/admin/settings/${encodeURIComponent(s.key)}`, {
            method: 'PATCH',
            body: { value: settingDrafts[s.key] },
          })
        )
      );
      notify(`Saved ${dirty.length} policy ${dirty.length === 1 ? 'change' : 'changes'}.`, 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save policy changes.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateSupportReport = async (
    reportId: number,
    status: string,
    resolutionNotes: string
  ) => {
    setBusyKey(`sup-${reportId}`);
    try {
      await apiRequest(`/api/admin/support-reports/${reportId}`, {
        method: 'PATCH',
        body: { status, resolutionNotes },
      });
      notify('Customer report updated.', 'success');
      await loadAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to update report.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const dirtySettingsCount = settings.filter(
    (s) => (settingDrafts[s.key] ?? s.value) !== s.value
  ).length;

  const sectionMeta: Record<AdminSection, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
    dashboard: { label: 'Main Dashboard', icon: LayoutDashboard },
    users: { label: 'User Management', icon: Users },
    managers: { label: 'Parking Managers', icon: UserCog },
    infrastructure: { label: 'Parking Infrastructure', icon: Building2 },
    finance: { label: 'Financial Management', icon: CreditCard },
    security: { label: 'Security & Audit Logs', icon: ShieldCheck },
    support: { label: 'Customer Reports', icon: HelpCircle },
    categories: { label: 'Parking Configuration', icon: Tag },
    system: { label: 'Notifications & Backups', icon: DatabaseBackup },
  };
  const ActiveSectionIcon = sectionMeta[section].icon;

  return (
    <div key={section} className="flex-1 flex flex-col min-h-[calc(100vh-57px)] bg-transparent slotix-page-in">
      {/* Main Content (Spacious full-width workspace — navigation consolidated in primary AppShell sidebar) */}
      <main className="flex-1 w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3 sm:gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <ActiveSectionIcon className="w-5 h-5 text-[#1CD4C6] shrink-0" />
              <h1 className="text-xl lg:text-2xl font-bold text-[#F2F6F8] truncate">
                {sectionMeta[section].label}
              </h1>
            </div>
            <p className="text-xs text-[#8B9BA3] mt-1">
              Slotix AI platform-wide governance, infrastructure, and operational audit
            </p>
          </div>
          {/* Configuration panels own their own data load, so only one refresh control is shown. */}
          {!['categories', 'system'].includes(section) && (
            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 min-h-[38px] rounded-xl border border-[#222A2E] bg-[#111A1E] hover:border-[#1CD4C6]/50 px-3 py-2 text-xs font-medium text-[#F2F6F8] slotix-transition slotix-press cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1CD4C6]' : ''}`} />
              Refresh
            </button>
          )}
        </div>

        {/* 1. MAIN DASHBOARD */}
        {section === 'dashboard' && !dashboard && loading && (
          <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((key) => (
              <SkeletonBlock key={key} className="h-[118px]" />
            ))}
          </div>
        )}

        {section === 'dashboard' && dashboard && (
          <AdminDashboardPanels
            kpis={dashboard.kpis}
            facilityPerformance={dashboard.facilityPerformance}
            integrationHealth={dashboard.integrationHealth}
            auditLogs={auditLogs}
            supportReports={supportReports}
            feedback={feedback}
            finance={financeSummary}
            transactions={transactions}
            onSelectSection={(next) => onSelectSection?.(next)}
          />
        )}

        {/* 2. USER MANAGEMENT */}
        {section === 'users' && (
          <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#222A2E] text-[#8B9BA3]">
                <tr>
                  <th className="py-3 px-4 font-medium">User</th>
                  <th className="py-3 px-4 font-medium">Email</th>
                  <th className="py-3 px-4 font-medium">Role</th>
                  <th className="py-3 px-4 font-medium">Account Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#222A2E]/70">
                {users.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-[#8B9BA3]">
                      No registered user accounts found.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                  <tr key={u.id} className="hover:bg-[#222A2E]/25">
                    <td className="py-3 px-4 font-medium text-white">{u.fullName}</td>
                    <td className="py-3 px-4 text-[#B7C4C9] font-mono">{u.email}</td>
                    <td className="py-3 px-4">
                      <select
                        disabled={busyKey === `user-${u.id}`}
                        value={u.role}
                        onChange={(e) => void handleUpdateUser(u.id, { role: e.target.value })}
                        className="rounded bg-[#111A1E] border border-[#32383B] px-2.5 py-1 text-xs text-[#F2F6F8] cursor-pointer"
                      >
                        <option value="normal_user">Normal User</option>
                        <option value="parking_manager">Parking Manager</option>
                        <option value="admin">Admin</option>
                      </select>
                    </td>
                    <td className="py-3 px-4">
                      <select
                        disabled={busyKey === `user-${u.id}`}
                        value={u.status}
                        onChange={(e) => void handleUpdateUser(u.id, { status: e.target.value })}
                        className="rounded bg-[#111A1E] border border-[#32383B] px-2.5 py-1 text-xs text-[#F2F6F8] cursor-pointer"
                      >
                        <option value="active">Active</option>
                        <option value="suspended">Suspended</option>
                      </select>
                    </td>
                  </tr>
                ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {section === 'users' && (
          <AdminUserControls
            users={users}
            onMutated={() => {
              void loadAll();
              onDataMutated();
            }}
          />
        )}

        {/* 5. PARKING CONFIGURATION */}
        {section === 'categories' && (
          <AdminParkingConfigPanel
            locations={locations.map((location) => ({
              id: location.id,
              name: location.name,
              code: location.code,
            }))}
          />
        )}



        {/* 6. NOTIFICATIONS & BACKUPS */}
        {/* 6. NOTIFICATIONS & BACKUPS */}
        {section === 'system' && <AdminSystemPanel />}

        {/* 3. PARKING MANAGER MANAGEMENT */}
        {section === 'managers' && (
          <div className="grid lg:grid-cols-3 gap-6">
            <form
              onSubmit={handleAssignManager}
              className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-5 space-y-3.5 text-xs h-fit"
            >
              <h2 className="text-sm font-semibold text-white">Assign Facility to Manager</h2>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Manager / Admin Account</span>
                <select
                  value={assignManagerId}
                  onChange={(e) => setAssignManagerId(e.target.value)}
                  className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                >
                  {managerCandidates.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.fullName} ({m.email})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Parking Location</span>
                <select
                  value={assignLocationId}
                  onChange={(e) => setAssignLocationId(e.target.value)}
                  className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                >
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.code} — {l.name}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                disabled={busyKey === 'assign-mgr'}
                className="w-full rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] py-2 font-bold text-[#0B1215] cursor-pointer"
              >
                Assign Location
              </button>
            </form>

            <div className="lg:col-span-2 rounded-xl bg-[#111A1E] border border-[#222A2E] divide-y divide-[#222A2E]/80 h-fit">
              {assignments.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#8B9BA3]">
                  No manager-to-location assignments configured yet.
                </div>
              ) : (
                assignments.map((a) => (
                  <div key={a.id} className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-white">{a.managerName}</div>
                      <div className="text-xs text-[#8B9BA3]">
                        {a.managerEmail} · Assigned to{' '}
                        <span className="text-[#1CD4C6] font-mono">{a.locationCode}</span> (
                        {a.locationName})
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === `revoke-${a.id}`}
                      onClick={() => void handleRevokeAssignment(a.id)}
                      className="p-2 rounded-lg text-[#8B9BA3] hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                      aria-label="Revoke assignment"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 4. PARKING INFRASTRUCTURE MANAGEMENT (NO EV Charging Management) */}
        {section === 'infrastructure' && (
          <div className="grid lg:grid-cols-3 gap-6">
            <form
              onSubmit={handleCreateLocation}
              className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-5 space-y-3 text-xs h-fit"
            >
              <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-[#1CD4C6]" />
                Add Parking Facility
              </h2>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Facility Code</span>
                <input
                  required
                  placeholder="SF-SOA-09"
                  value={newLocCode}
                  onChange={(e) => setNewLocCode(e.target.value)}
                  className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white font-mono uppercase"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Facility Name</span>
                <input
                  required
                  placeholder="SoMa Tech Plaza Garage"
                  value={newLocName}
                  onChange={(e) => setNewLocName(e.target.value)}
                  className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Street Address</span>
                <input
                  required
                  placeholder="450 Howard St, San Francisco"
                  value={newLocAddress}
                  onChange={(e) => setNewLocAddress(e.target.value)}
                  className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                  <span className="text-[#8B9BA3]">City</span>
                  <input
                    required
                    value={newLocCity}
                    onChange={(e) => setNewLocCity(e.target.value)}
                    className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#8B9BA3]">Rate (₹/hr)</span>
                  <input
                    required
                    type="number"
                    step="0.5"
                                        value={newLocRateRupees}
                    onChange={(e) => setNewLocRateRupees(e.target.value)}
                    className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white font-mono"
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="space-y-1">
                  <span className="text-[#8B9BA3]">Latitude</span>
                  <input
                    required
                    type="number"
                    step="0.0001"
                    value={newLocLat}
                    onChange={(e) => setNewLocLat(e.target.value)}
                    className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-2.5 py-2 text-white font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#8B9BA3]">Longitude</span>
                  <input
                    required
                    type="number"
                    step="0.0001"
                    value={newLocLng}
                    onChange={(e) => setNewLocLng(e.target.value)}
                    className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-2.5 py-2 text-white font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[#8B9BA3]">Slots</span>
                  <input
                    required
                    type="number"
                    min="2"
                    max="40"
                    value={newLocSlots}
                    onChange={(e) => setNewLocSlots(e.target.value)}
                    className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-2.5 py-2 text-white font-mono"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={busyKey === 'create-loc'}
                className="w-full rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] py-2.5 font-bold text-[#0B1215] cursor-pointer"
              >
                {busyKey === 'create-loc' ? 'Provisioning...' : 'Deploy Parking Facility'}
              </button>
            </form>

            {/* 2-Column Tactile Facility Cards with Inline Status Switchers */}
            <div className="lg:col-span-2 grid md:grid-cols-2 gap-4 h-fit">
              {locations.map((loc) => {
                const freePct =
                  loc.totalSlots > 0 ? Math.round((loc.availableSlots / loc.totalSlots) * 100) : 0;
                const isBusy = busyKey === `loc-st-${loc.id}`;
                return (
                  <div
                    key={loc.id}
                    className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 flex flex-col justify-between gap-3.5"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[11px] font-mono text-[#1CD4C6] flex items-center gap-1.5 flex-wrap">
                            <span>{loc.code}</span>
                            {loc.isDemoData ? (
                              <span className="text-amber-300 font-sans font-semibold">· Demo Facility</span>
                            ) : (
                              <span className="text-emerald-400 font-sans font-semibold">· Live Operational</span>
                            )}
                          </div>
                          <h3 className="text-sm font-semibold text-white truncate mt-0.5">
                            {loc.name}
                          </h3>
                          <p className="text-xs text-[#8B9BA3] truncate">{loc.address}</p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => openConfigureLocation(loc)}
                            aria-label={`Configure zones, slots, and cameras for ${loc.name}`}
                            title="Configure zones, slots & cameras"
                            className="p-1.5 rounded-lg border border-[#32383B] bg-[#111A1E] text-[#B7C4C9] hover:border-[#1CD4C6] hover:text-[#1CD4C6] cursor-pointer"
                          >
                            <Sliders className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditLocation(loc)}
                            aria-label={`Edit ${loc.name}`}
                            title="Edit facility details"
                            className="p-1.5 rounded-lg border border-[#32383B] bg-[#111A1E] text-[#B7C4C9] hover:border-[#1CD4C6] hover:text-[#1CD4C6] cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <span
                            className={`text-xs font-semibold capitalize ${
                              loc.status === 'active'
                                ? 'text-emerald-400'
                                : loc.status === 'maintenance'
                                  ? 'text-amber-400'
                                  : 'text-rose-400'
                            }`}
                          >
                            {loc.status}
                          </span>
                        </div>
                      </div>

                      {/* Capacity Bar & Live Figures */}
                      <div className="space-y-1.5 pt-1">
                        <div className="h-1.5 w-full rounded-full bg-[#222A2E] overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              loc.status !== 'active'
                                ? 'bg-[#5C6D75]'
                                : freePct > 30
                                  ? 'bg-emerald-400'
                                  : freePct > 0
                                    ? 'bg-amber-400'
                                    : 'bg-rose-500'
                            }`}
                            style={{ width: `${freePct}%` }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-[#B7C4C9] font-mono tabular-nums">
                            {loc.availableSlots}/{loc.totalSlots} slots free · {loc.cameraCount} cams
                          </span>
                          <span className="font-mono font-semibold text-white tabular-nums">
                            {formatCurrency(loc.hourlyRateCents)}/hr
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* One-Click Segmented Status Controls */}
                    <div className="grid grid-cols-3 gap-1.5 pt-2 border-t border-[#222A2E]/80">
                      {(
                        [
                          { id: 'active', label: 'Active' },
                          { id: 'maintenance', label: 'Maintenance' },
                          { id: 'inactive', label: 'Offline' },
                        ] as const
                      ).map((opt) => {
                        const active = loc.status === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isBusy || active}
                            onClick={() => void handleUpdateLocationStatus(loc.id, opt.id)}
                            className={`py-1.5 px-2 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                              active
                                ? opt.id === 'active'
                                  ? 'bg-[#15B8AB] text-[#0B1215]'
                                  : opt.id === 'maintenance'
                                    ? 'bg-amber-400 text-[#0B1215]'
                                    : 'bg-rose-500 text-white'
                                : 'bg-[#111A1E] border border-[#222A2E] text-[#B7C4C9] hover:border-[#3C4A50] hover:text-white cursor-pointer'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 5. FINANCIAL MANAGEMENT (NO Platform Commission Management) */}
        {section === 'finance' && (
          <div className="space-y-5">
            <div className="grid sm:grid-cols-3 gap-4">
              <div className="slotix-panel rounded-xl bg-[#111A1E] border border-[#222A2E] p-4">
                <div className="text-xs text-[#8B9BA3]">Platform Verified Gross</div>
                <div className="font-mono text-2xl font-bold text-emerald-400 mt-1 tabular-nums">
                  {formatCurrency(financeSummary.verifiedGrossCents)}
                </div>
              </div>
              <div className="slotix-panel rounded-xl bg-[#111A1E] border border-[#222A2E] p-4">
                <div className="text-xs text-[#8B9BA3]">Total Refunded</div>
                <div className="font-mono text-2xl font-bold text-amber-400 mt-1 tabular-nums">
                  {formatCurrency(financeSummary.refundedCents)}
                </div>
              </div>
              <div className="slotix-panel rounded-xl bg-[#111A1E] border border-[#222A2E] p-4">
                <div className="text-xs text-[#8B9BA3]">Pending Verification</div>
                <div className="font-mono text-2xl font-bold text-[#DCE6E9] mt-1 tabular-nums">
                  {formatCurrency(financeSummary.pendingCents)}
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#222A2E] text-[#8B9BA3]">
                  <tr>
                    <th className="py-3 px-4 font-medium">Provider Ref</th>
                    <th className="py-3 px-4 font-medium">Facility / Booking</th>
                    <th className="py-3 px-4 font-medium">Customer</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#222A2E]/70">
                  {transactions.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-[#8B9BA3]">
                        No payment records exist yet.
                      </td>
                    </tr>
                  ) : (
                    transactions.map((t) => (
                      <tr key={t.id}>
                        <td className="py-3 px-4 font-mono text-[#B7C4C9]">
                          {t.providerReference}
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-white">{t.locationName}</div>
                          <div className="font-mono text-[11px] text-[#8B9BA3]">{t.bookingRef}</div>
                        </td>
                        <td className="py-3 px-4 text-[#8B9BA3]">{t.customerEmail}</td>
                        <td
                          className={`py-3 px-4 capitalize font-medium ${
                            t.status === 'verified'
                              ? 'text-emerald-400'
                              : t.status === 'failed'
                                ? 'text-rose-400'
                                : t.status === 'refunded' || t.status === 'refund_pending'
                                  ? 'text-amber-400'
                                  : 'text-[#1CD4C6]'
                          }`}
                        >
                          {t.status.replace('_', ' ')}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-white tabular-nums">
                          {formatCurrency(t.amountCents, t.currency)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 6. SECURITY & SYSTEM CONFIGURATION */}
        {section === 'security' && (
          <div className="grid lg:grid-cols-2 gap-6">
            <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-5 space-y-4 h-fit">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-[#1CD4C6]" />
                  Security &amp; AI Threshold Policies
                </h2>
                {dirtySettingsCount > 0 && (
                  <span className="text-[11px] font-mono text-amber-300 tabular-nums">
                    {dirtySettingsCount} unsaved
                  </span>
                )}
              </div>

              <div className="space-y-4">
                {settings.map((s) => {
                  const rawDraft = settingDrafts[s.key] ?? s.value;
                  const numericVal = Number(rawDraft);
                  const isConfidence = isConfidenceKey(s.key) && !Number.isNaN(numericVal);
                  const isMinutes = isMinuteKey(s.key) && !Number.isNaN(numericVal);
                  const isChanged = rawDraft !== s.value;

                  // Support either 0..1 decimals (e.g. 0.85) or 0..100 percentages
                  const usesDecimalScale = isConfidence && Number(s.value) <= 1;
                  const percentDisplay = isConfidence
                    ? Math.round(usesDecimalScale ? numericVal * 100 : numericVal)
                    : null;

                  return (
                    <div
                      key={s.key}
                      className="rounded-lg bg-[#111A1E] border border-[#222A2E]/90 p-3.5 space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[#F2F6F8]">
                          {formatSettingTitle(s.key)}
                          {percentDisplay !== null && (
                            <span className="ml-2 font-mono text-[#1CD4C6] tabular-nums">
                              ({percentDisplay}%)
                            </span>
                          )}
                        </span>
                        <span className="text-[11px] text-[#5C6D75] capitalize">{s.category}</span>
                      </div>

                      {s.description && (
                        <p className="text-[11px] text-[#8B9BA3] leading-relaxed">{s.description}</p>
                      )}

                      {isConfidence ? (
                        <div className="space-y-1.5">
                          <input
                            type="range"
                            min={usesDecimalScale ? 0.5 : 50}
                            max={usesDecimalScale ? 0.99 : 99}
                            step={usesDecimalScale ? 0.01 : 1}
                            value={numericVal}
                            onChange={(e) =>
                              setSettingDrafts((prev) => ({ ...prev, [s.key]: e.target.value }))
                            }
                            className="w-full accent-cyan-400 cursor-pointer"
                          />
                          <div className="flex items-center justify-between text-[10px] font-mono text-[#5C6D75]">
                            <span>50% (Permissive)</span>
                            <span>99% (Strict Manual Review)</span>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-2">
                          <input
                            type={isMinutes ? 'number' : 'text'}
                            min={isMinutes ? 0 : undefined}
                            value={rawDraft}
                            onChange={(e) =>
                              setSettingDrafts((prev) => ({ ...prev, [s.key]: e.target.value }))
                            }
                            className="flex-1 rounded-md bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs font-mono text-white"
                          />
                          {isMinutes && (
                            <span className="text-xs text-[#8B9BA3] shrink-0">minutes</span>
                          )}
                          {isChanged && (
                            <button
                              type="button"
                              disabled={busyKey === `setting-${s.key}`}
                              onClick={() => void handleSaveSetting(s.key)}
                              className="rounded-md bg-[#15B8AB]/20 hover:bg-[#15B8AB]/30 border border-[#15B8AB]/40 px-2.5 py-2 text-xs font-semibold text-[#1CD4C6] cursor-pointer"
                            >
                              Apply
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={busyKey === 'save-all-settings' || dirtySettingsCount === 0}
                onClick={() => void handleSaveAllDirtySettings()}
                className="w-full rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] disabled:bg-[#222A2E] disabled:text-[#5C6D75] py-2.5 text-xs font-bold text-[#0B1215] transition-colors cursor-pointer"
              >
                {busyKey === 'save-all-settings'
                  ? 'Updating Policies...'
                  : dirtySettingsCount > 0
                    ? `Update ${dirtySettingsCount} ${
                        dirtySettingsCount === 1 ? 'Policy' : 'Policies'
                      }`
                    : 'All Policies Saved'}
              </button>
            </div>

            <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-hidden h-fit">
              <div className="px-4 py-3.5 border-b border-[#222A2E] text-sm font-semibold text-white">
                Security &amp; Operational Audit Trail
              </div>
              <div className="divide-y divide-[#222A2E]/80 max-h-[600px] overflow-y-auto">
                {auditLogs.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[#8B9BA3]">
                    No audit actions logged yet.
                  </div>
                ) : (
                  auditLogs.map((log) => (
                    <div key={log.id} className="p-3.5 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-[#1CD4C6]">{log.action}</span>
                        <span className="text-[11px] text-[#5C6D75] tabular-nums">
                          {formatDateTime(log.createdAt)}
                        </span>
                      </div>
                      <div className="text-[#8B9BA3]">
                        Actor: {log.actorEmail} ({log.actorRole}) · {log.entityType} #{log.entityId}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* 7. CUSTOMER REPORTS & HELP REPORTS */}
        {section === 'support' && (
          <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] divide-y divide-[#222A2E]/80">
            {supportReports.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#8B9BA3]">
                No customer reports or support tickets submitted yet.
              </div>
            ) : (
              supportReports.map((r) => (
                <div key={r.id} className="p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-bold text-[#1CD4C6]">{r.reportRef}</span>
                        <span className="text-[#5C6D75]">·</span>
                        <span className="capitalize text-amber-300">{r.priority} priority</span>
                        <span className="text-[#5C6D75]">·</span>
                        <span className="text-[#8B9BA3]">{r.category.replace('_', ' ')}</span>
                      </div>
                      <div className="text-sm font-semibold text-white">{r.subject}</div>
                      <p className="text-xs text-[#B7C4C9] leading-relaxed">{r.description}</p>
                      <div className="text-[11px] text-[#5C6D75]">
                        Submitted by {r.customerName} ({r.customerEmail}) ·{' '}
                        {formatDateTime(r.createdAt)}
                      </div>
                    </div>

                    <select
                      disabled={busyKey === `sup-${r.id}`}
                      value={r.status}
                      onChange={(e) =>
                        void handleUpdateSupportReport(
                          r.id,
                          e.target.value,
                          resolutionDrafts[r.id] ||
                            (e.target.value === 'resolved'
                              ? 'Investigated and resolved by Slotix AI Admin.'
                              : '')
                        )
                      }
                      className="rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-1.5 text-xs text-white cursor-pointer"
                    >
                      <option value="open">Open</option>
                      <option value="in_review">In Review</option>
                      <option value="resolved">Resolved</option>
                      <option value="closed">Closed</option>
                    </select>
                  </div>

                  {/* Resolution Note Input */}
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      value={resolutionDrafts[r.id] ?? ''}
                      onChange={(e) =>
                        setResolutionDrafts((prev) => ({ ...prev, [r.id]: e.target.value }))
                      }
                      placeholder="Add admin resolution note..."
                      className="flex-1 rounded-lg bg-[#111A1E] border border-[#222A2E] px-3 py-1.5 text-xs text-[#DCE6E9] placeholder:text-[#5C6D75]"
                    />
                    <button
                      type="button"
                      disabled={busyKey === `sup-${r.id}`}
                      onClick={() =>
                        void handleUpdateSupportReport(
                          r.id,
                          r.status,
                          resolutionDrafts[r.id] || ''
                        )
                      }
                      className="rounded-lg border border-[#32383B] hover:border-[#1CD4C6]/70 px-3 py-1.5 text-xs font-medium text-[#1CD4C6] cursor-pointer whitespace-nowrap"
                    >
                      Save Note
                    </button>
                  </div>
                </div>
              ))
            )}

            {/* 8. SESSION FEEDBACK (RATINGS & COMMENTS) */}
            {feedback.length > 0 && (
              <div className="space-y-3 p-4">
                {feedback.map((f) => (
                  <div key={f.id} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-amber-400">
                        {'★'.repeat(f.rating)}
                        {'☆'.repeat(5 - f.rating)}
                      </span>
                      <span className="text-xs text-[#DCE6E9]">{f.customerName}</span>
                      <span className="text-xs text-[#8B9BA3]">
                        {f.bookingRef} · {f.locationName}
                      </span>
                      <span className="ml-auto text-[11px] text-[#8B9BA3]">
                        {formatDateTime(f.createdAt)}
                      </span>
                    </div>
                    {f.comment && <p className="text-xs text-[#B7C4C9]">{f.comment}</p>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Edit Parking Facility Modal (wired to PATCH /api/admin/locations/:id) */}
      {editingLoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1215]/80 backdrop-blur-sm p-3.5 sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setEditingLoc(null);
          }}
        >
          <form
            onSubmit={handleSaveEditedLocation}
            className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#111A1E] border border-[#222A2E] p-5 sm:p-6 space-y-4 shadow-2xl text-xs"
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-[#F2F6F8]">Edit Parking Facility</h3>
                <p className="text-[11px] font-mono text-[#1CD4C6]">{editingLoc.code}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingLoc(null)}
                aria-label="Close facility editor"
                className="p-2 rounded-lg text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-[#8B9BA3]">Facility Name</span>
              <input
                required
                value={editLocName}
                onChange={(e) => setEditLocName(e.target.value)}
                className="w-full min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-[#F2F6F8]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[#8B9BA3]">Street Address</span>
              <input
                required
                value={editLocAddress}
                onChange={(e) => setEditLocAddress(e.target.value)}
                className="w-full min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-[#F2F6F8]"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">City</span>
                <input
                  required
                  value={editLocCity}
                  onChange={(e) => setEditLocCity(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-[#F2F6F8]"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Hourly Rate (₹/hr)</span>
                <input
                  required
                  type="number"
                  step="0.5"
                  min="1"
                  value={editLocRateRupees}
                  onChange={(e) => setEditLocRateRupees(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-[#F2F6F8] font-mono"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Latitude</span>
                <input
                  required
                  type="number"
                  step="0.0001"
                  value={editLocLat}
                  onChange={(e) => setEditLocLat(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-[#F2F6F8] font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Longitude</span>
                <input
                  required
                  type="number"
                  step="0.0001"
                  value={editLocLng}
                  onChange={(e) => setEditLocLng(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-[#F2F6F8] font-mono"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[#8B9BA3]">Opening Hours</span>
                <input
                  required
                  value={editLocHours}
                  onChange={(e) => setEditLocHours(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-[#F2F6F8]"
                />
              </label>
            </div>

            {editingLoc.isDemoData ? (
              <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-3.5 py-2.5 text-amber-200">
                Seeded Demo Facility — demo records cannot be converted into operational facilities
                by relabeling. Create a new operational facility using verified real-world details.
              </div>
            ) : (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-3.5 py-2.5 text-emerald-300">
                Live Operational Facility — persisted in Cloud SQL.
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingLoc(null)}
                className="min-h-[40px] rounded-xl border border-[#32383B] bg-[#162228] hover:bg-[#1C2A31] px-4 py-2 text-xs font-semibold text-[#F2F6F8] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyKey === `edit-loc-${editingLoc.id}`}
                className="min-h-[40px] rounded-xl bg-[#1CD4C6] hover:bg-[#15B8AB] px-4 py-2 text-xs font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
              >
                {busyKey === `edit-loc-${editingLoc.id}` ? 'Saving...' : 'Save Facility Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Configure Facility Zones, Slots & Cameras Modal */}
      {configLoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1215]/80 backdrop-blur-sm p-3.5 sm:p-4"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfigLoc(null);
          }}
        >
          <div className="w-full max-w-3xl max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#111A1E] border border-[#222A2E] p-5 sm:p-6 space-y-5 shadow-2xl text-xs">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#F2F6F8]">
                  Configure Infrastructure · {configLoc.name}
                </h3>
                <p className="text-[11px] font-mono text-[#1CD4C6]">
                  {configLoc.code} · {configLoc.isDemoData ? 'Demo Facility' : 'Live Operational'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfigLoc(null)}
                aria-label="Close infrastructure configuration"
                className="p-2 rounded-lg text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {loadingConfig || !facilityConfig ? (
              <div className="py-10 text-center text-[#8B9BA3]">
                Loading zones, slots, and cameras from Cloud SQL...
              </div>
            ) : (
              <div className="grid md:grid-cols-3 gap-4">
                {/* Zones */}
                <form
                  onSubmit={handleAddZone}
                  className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-3"
                >
                  <div className="font-semibold text-[#F2F6F8]">
                    Zones ({facilityConfig.zones.length})
                  </div>
                  <div className="max-h-32 overflow-y-auto space-y-1.5">
                    {facilityConfig.zones.map((z) => (
                      <div
                        key={z.id}
                        className="rounded-lg bg-[#111A1E] px-2.5 py-1.5 flex items-center justify-between"
                      >
                        <span className="text-[#F2F6F8] truncate">{z.name}</span>
                        <span className="font-mono text-[10px] text-[#1CD4C6]">{z.floor}</span>
                      </div>
                    ))}
                  </div>
                  <input
                    required
                    placeholder="Zone Name (e.g. South Deck)"
                    value={newZoneName}
                    onChange={(e) => setNewZoneName(e.target.value)}
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  />
                  <input
                    required
                    placeholder="Floor (e.g. Level 2)"
                    value={newZoneFloor}
                    onChange={(e) => setNewZoneFloor(e.target.value)}
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  />
                  <button
                    type="submit"
                    disabled={busyKey === 'add-zone'}
                    className="w-full rounded-lg bg-[#1CD4C6] hover:bg-[#15B8AB] py-2 font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
                  >
                    {busyKey === 'add-zone' ? 'Adding...' : 'Add Zone'}
                  </button>
                </form>

                {/* Slots */}
                <form
                  onSubmit={handleAddSlot}
                  className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-3"
                >
                  <div className="font-semibold text-[#F2F6F8]">
                    Slots ({facilityConfig.slots.length})
                  </div>
                  <div className="max-h-32 overflow-y-auto flex flex-wrap gap-1.5">
                    {facilityConfig.slots.map((s) => (
                      <span
                        key={s.id}
                        className="rounded-md bg-[#111A1E] border border-[#222A2E] px-2 py-1 font-mono text-[10px] text-[#F2F6F8]"
                      >
                        {s.slotCode}
                      </span>
                    ))}
                  </div>
                  <select
                    required
                    value={newSlotZoneId}
                    onChange={(e) => setNewSlotZoneId(e.target.value)}
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  >
                    {facilityConfig.zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.name} ({z.floor})
                      </option>
                    ))}
                  </select>
                  <input
                    required
                    placeholder="Slot Code (e.g. B-12)"
                    value={newSlotCode}
                    onChange={(e) => setNewSlotCode(e.target.value)}
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8] font-mono uppercase"
                  />
                  <select
                    value={newSlotVehicleType}
                    onChange={(e) =>
                      setNewSlotVehicleType(e.target.value as 'car' | 'suv' | 'motorcycle')
                    }
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  >
                    <option value="car">Car</option>
                    <option value="suv">SUV</option>
                    <option value="motorcycle">Motorcycle</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busyKey === 'add-slot' || facilityConfig.zones.length === 0}
                    className="w-full rounded-lg bg-[#1CD4C6] hover:bg-[#15B8AB] py-2 font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
                  >
                    {busyKey === 'add-slot' ? 'Adding...' : 'Add Slot'}
                  </button>
                </form>

                {/* Cameras */}
                <form
                  onSubmit={handleAddCamera}
                  className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-3"
                >
                  <div className="font-semibold text-[#F2F6F8]">
                    Cameras ({facilityConfig.cameras.length})
                  </div>
                  <div className="max-h-32 overflow-y-auto space-y-1.5">
                    {facilityConfig.cameras.map((c) => (
                      <div
                        key={c.id}
                        className="rounded-lg bg-[#111A1E] px-2.5 py-1.5 flex items-center justify-between gap-2"
                      >
                        <span className="font-mono text-[10px] text-[#F2F6F8] truncate">
                          {c.sourceCameraId}
                        </span>
                        <span className="text-[10px] text-[#8B9BA3]">{c.status}</span>
                      </div>
                    ))}
                  </div>
                  <input
                    required
                    placeholder="Camera ID (e.g. CAM-GATE-02)"
                    value={newCamId}
                    onChange={(e) => setNewCamId(e.target.value)}
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8] font-mono uppercase"
                  />
                  <input
                    required
                    placeholder="Camera Name (e.g. Exit Gate ANPR)"
                    value={newCamName}
                    onChange={(e) => setNewCamName(e.target.value)}
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  />
                  <select
                    value={newCamProtocol}
                    onChange={(e) =>
                      setNewCamProtocol(e.target.value as 'ONVIF' | 'RTSP' | 'HTTP')
                    }
                    className="w-full rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  >
                    <option value="ONVIF">ONVIF</option>
                    <option value="RTSP">RTSP</option>
                    <option value="HTTP">HTTP</option>
                  </select>
                  <button
                    type="submit"
                    disabled={busyKey === 'add-cam'}
                    className="w-full rounded-lg bg-[#1CD4C6] hover:bg-[#15B8AB] py-2 font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
                  >
                    {busyKey === 'add-cam' ? 'Registering...' : 'Add Camera'}
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
