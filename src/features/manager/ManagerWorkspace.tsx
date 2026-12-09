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
  AlertTriangle,
  BarChart3,
  Building2,
  Camera,
  CheckCircle2,
  CreditCard,
  FileText,
  Grid3X3,
  LayoutDashboard,
  LifeBuoy,
  LogIn,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Wrench,
  Play,
  X,
  Edit,
  Trash2,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { apiRequest, getAuthHeaders } from '../../services/api';
import { PlateBadge } from '../../components/PlateBadge';
import { useToast } from '../../components/Toast';
import { SkeletonBlock } from '../../components/ui/SlotixUI';
import { CameraLivePreview } from './CameraLivePreview';
import { RoiPlateStrip, type RoiDetection } from './RoiPlateStrip';
import { ManagerGateControls } from './ManagerGateControls';
import { useDemoSimulation } from '../../context/DemoSimulationContext';
import {
  AuditLogEntry,
  BookingRecord,
  CameraRecord,
  CctvEventRecord,
  OperationalReport,
  ParkingSlot,
  ParkingZone,
  PaymentRecord,
  LocationSummary,
} from '../../types/slotix';
import { formatCurrency, formatDateTime, formatRelativeTime } from '../../utils/format';
import {
  ManagerConflictsPanel,
  ManagerOverstayPanel,
  ManagerRequestsPanel,
} from './ManagerOpsPanels';
import { VideoInfoPanel } from './VideoInfoPanel';
import { ReportsAnalyticsView } from '../reports/ReportsAnalyticsView';
import {
  ManagerAnalyticsSnapshot,
  ManagerConflictRow,
  ManagerDashboardPanels,
  ManagerOpsSnapshot,
  ManagerOverstayRow,
} from '../dashboards/ManagerDashboardPanels';

export type ManagerSection =
  | 'dashboard'
  | 'slots'
  | 'bookings'
  | 'cctv'
  | 'finance'
  | 'reports'
  | 'overstay'
  | 'conflicts'
  | 'requests';

interface ManagerDashboardResponse {
  locations: LocationSummary[];
  summary: {
    totalLocations: number;
    totalSlots: number;
    availableSlots: number;
    occupiedSlots: number;
    reservedSlots: number;
    maintenanceSlots: number;
    activeSessions: number;
    todayRevenueCents: number;
    totalVerifiedRevenueCents: number;
    pendingCctvReviews: number;
  };
}

interface ManagerWorkspaceProps {
  activeSection?: ManagerSection;
  onDataMutated: () => void;
  onSelectSection?: (section: ManagerSection) => void;
}

interface WorkerCameraStatus {
  cameraId: number;
  state: string;
  lastError: string;
  online: boolean;
  framesRead: number;
  accepted: number;
  reconnects: number;
}

/** Plain-language connection state for one camera. */
function cameraConnectionState(
  cam: { enabled: boolean },
  worker?: WorkerCameraStatus
): { label: string; tone: 'live' | 'connecting' | 'off'; detail: string } {
  if (!cam.enabled) {
    return { label: 'Disabled', tone: 'off', detail: 'Scanning is off for this camera.' };
  }
  if (!worker || !worker.online) {
    return {
      label: 'Connecting…',
      tone: 'connecting',
      detail: 'Waiting for the ANPR worker to report this camera.',
    };
  }
  if (worker.state === 'streaming') {
    return {
      label: 'Live & Scanning',
      tone: 'live',
      detail: `Frames read: ${worker.framesRead} · plates saved: ${worker.accepted}`,
    };
  }
  if (worker.state === 'reconnecting') {
    return {
      label: 'Connecting…',
      tone: 'connecting',
      detail: worker.lastError || 'Retrying the stream every 3 seconds.',
    };
  }
  return {
    label: 'Offline',
    tone: 'off',
    detail: worker.lastError || 'The worker is not streaming this camera.',
  };
}

function CameraStatusPill({
  cam,
  worker,
}: {
  cam: { enabled: boolean };
  worker?: WorkerCameraStatus;
}) {
  const state = cameraConnectionState(cam, worker);
  const toneClass =
    state.tone === 'live'
      ? 'text-emerald-400'
      : state.tone === 'connecting'
        ? 'text-amber-400'
        : 'text-[#8B9BA3]';
  const dotClass =
    state.tone === 'live'
      ? 'bg-emerald-400'
      : state.tone === 'connecting'
        ? 'bg-amber-400 animate-pulse'
        : 'bg-[#5C6D75]';
  return (
    <span
      className={`inline-flex items-center gap-1 text-[10px] font-medium ${toneClass}`}
      title={state.detail}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${dotClass}`} />
      {state.label}
    </span>
  );
}

export function ManagerWorkspace({
  activeSection = 'dashboard',
  onDataMutated,
  onSelectSection,
}: ManagerWorkspaceProps) {
  const { notify } = useToast();
  const {
    enabled: demoEnabled,
    detections: demoDetections,
    latest: demoLatest,
    metrics: demoMetrics,
    slotOverrides: demoSlotOverrides,
    registerSlotCodes,
    setEnabled: setDemoEnabled,
  } = useDemoSimulation();
  const section: ManagerSection = activeSection;
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [dashboard, setDashboard] = useState<ManagerDashboardResponse | null>(null);
  const [opsSnapshot, setOpsSnapshot] = useState<ManagerOpsSnapshot | null>(null);
  const [analyticsSnapshot, setAnalyticsSnapshot] = useState<ManagerAnalyticsSnapshot | null>(null);
  const [selectedLocId, setSelectedLocId] = useState<number | null>(null);
  const [zones, setZones] = useState<ParkingZone[]>([]);
  const [slots, setSlots] = useState<ParkingSlot[]>([]);
  const [bookings, setBookings] = useState<BookingRecord[]>([]);

  // Camera / ANPR state
  const [cameras, setCameras] = useState<CameraRecord[]>([]);
  const [cctvEvents, setCctvEvents] = useState<CctvEventRecord[]>([]);
  const [workerCameras, setWorkerCameras] = useState<Record<number, WorkerCameraStatus>>({});
  const [cameraEvents, setCameraEvents] = useState<CctvEventRecord[]>([]);

  // Camera CRUD form state. sourceType chooses RTSP camera vs uploaded-video camera.
  const [showCameraForm, setShowCameraForm] = useState(false);
  const [newCamera, setNewCamera] = useState<{
    name: string;
    rtspUrl: string;
    username: string;
    password: string;
    locationId: string;
    zoneId: string;
    direction: 'entry' | 'exit' | 'both';
    enabled: boolean;
    sourceType: 'rtsp' | 'video';
  }>({
    name: '',
    rtspUrl: '',
    username: '',
    password: '',
    locationId: '',
    zoneId: '',
    direction: 'both',
    enabled: true,
    sourceType: 'rtsp',
  });

  const resetNewCamera = (sourceType: 'rtsp' | 'video') =>
    setNewCamera({
      name: '',
      rtspUrl: '',
      username: '',
      password: '',
      locationId: '',
      zoneId: '',
      direction: 'both',
      enabled: true,
      sourceType,
    });

  // Camera detail state
  const [selectedCameraId, setSelectedCameraId] = useState<number | null>(null);
  const [inspectedSlot, setInspectedSlot] = useState<ParkingSlot | null>(null);
  // Slots main canvas filters.
  const [slotStatusFilter, setSlotStatusFilter] = useState<
    'all' | 'available' | 'occupied' | 'reserved'
  >('all');
  const [slotQuery, setSlotQuery] = useState('');

  // Demo simulation uses the real slot codes so it can flip bays in place.
  useEffect(() => {
    registerSlotCodes(slots.map((slot) => slot.slotCode));
  }, [slots, registerSlotCodes]);

  const displaySlotStatus = (slot: ParkingSlot): string =>
    demoEnabled && demoSlotOverrides[slot.slotCode]
      ? demoSlotOverrides[slot.slotCode]
      : slot.operationalStatus;
  const [selectedCamera, setSelectedCamera] = useState<CameraRecord | null>(null);
  const [latestFrameSuccess, setLatestFrameSuccess] = useState(false);
  // Camera sign-in draft. The API never returns a stored password, so the
  // password field starts empty and is only sent when the operator types one.
  const [credUsername, setCredUsername] = useState('');
  const [credPassword, setCredPassword] = useState('');

  // Finance & Reports
  const [financeSummary, setFinanceSummary] = useState({
    grossCents: 0,
    refundedCents: 0,
    verifiedCount: 0,
  });
  const [transactions, setTransactions] = useState<PaymentRecord[]>([]);
  const [reports, setReports] = useState<OperationalReport[]>([]);
  const [reportType, setReportType] = useState<
    'shift_handover' | 'daily_summary' | 'occupancy_audit'
  >('shift_handover');
  const [reportTitle, setReportTitle] = useState('');
  const [reportSummary, setReportSummary] = useState('');
  const [gateEvents, setGateEvents] = useState<AuditLogEntry[]>([]);
  const [gateSessionsCount, setGateSessionsCount] = useState(0);

  // Add extra slots form
  const [newSlotCount, setNewSlotCount] = useState('1');
  const [newSlotPrefix, setNewSlotPrefix] = useState('');
  const [newSlotVehicleType, setNewSlotVehicleType] = useState<'car' | 'suv' | 'motorcycle'>('car');
  const [newSlotZoneId, setNewSlotZoneId] = useState('');

  // Gate QR Verification state
  const [qrInput, setQrInput] = useState('');
  const [qrPurpose, setQrPurpose] = useState<'auto' | 'entry' | 'exit'>('auto');
  const [qrResult, setQrResult] = useState<{
    action: 'entry' | 'exit';
    bookingId: number;
    sessionId: number;
    actualDurationMinutes?: number;
    overstayChargeCents?: number;
  } | null>(null);

  const loadDashboardAndAll = useCallback(async () => {
    setLoading(true);
    try {
      const rangeTo = new Date();
      const rangeFrom = new Date(rangeTo.getTime() - 29 * 24 * 60 * 60 * 1000);
      const fromParam = rangeFrom.toISOString().slice(0, 10);
      const toParam = rangeTo.toISOString().slice(0, 10);

      const [dash, bRes, finRes, repRes, gateRes, camRes, evRes, overRes, confRes, reqRes, anaRes] =
        await Promise.all([
          apiRequest<ManagerDashboardResponse>('/api/manager/dashboard'),
          apiRequest<{ bookings: BookingRecord[] }>('/api/manager/bookings'),
          apiRequest<{
            transactions: PaymentRecord[];
            summary: { grossCents: number; refundedCents: number; verifiedCount: number };
          }>('/api/manager/finance'),
          apiRequest<{ reports: OperationalReport[] }>('/api/manager/reports'),
          apiRequest<{ sessions: Array<{ id: number }>; events: AuditLogEntry[] }>(
            '/api/manager/gate-history'
          ),
          apiRequest<{ cameras: CameraRecord[] }>('/api/cameras'),
          apiRequest<{ events: CctvEventRecord[] }>('/api/cctv-events'),
          apiRequest<{ overstays: ManagerOverstayRow[] }>('/api/manager/ops/overstay').catch(
            () => null
          ),
          apiRequest<{ conflicts: ManagerConflictRow[] }>('/api/manager/ops/conflicts').catch(
            () => null
          ),
          apiRequest<{ disputes: unknown[]; modifications: unknown[]; extensions: unknown[] }>(
            '/api/manager/ops/requests'
          ).catch(() => null),
          apiRequest<ManagerAnalyticsSnapshot>(
            `/api/manager/ops/analytics?from=${fromParam}&to=${toParam}`
          ).catch(() => null),
        ]);

      setDashboard(dash);
      setBookings(bRes.bookings);
      setTransactions(finRes.transactions);
      setFinanceSummary(finRes.summary);
      setReports(repRes.reports);
      setGateEvents(gateRes.events || []);
      setGateSessionsCount(gateRes.sessions?.length || 0);
      setCameras(camRes.cameras);
      setCctvEvents(evRes.events);
      setAnalyticsSnapshot(anaRes);
      setOpsSnapshot({
        overstays: overRes?.overstays ?? [],
        conflicts: confRes?.conflicts ?? [],
        disputes: reqRes?.disputes?.length ?? 0,
        modifications: reqRes?.modifications?.length ?? 0,
        extensions: reqRes?.extensions?.length ?? 0,
      });

      if (dash.locations.length > 0) {
        setSelectedLocId((prev) =>
          prev && dash.locations.some((l) => l.id === prev) ? prev : dash.locations[0].id
        );
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to load manager data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const loadSlotsForLocation = useCallback(
    async (locId: number) => {
      try {
        const res = await apiRequest<{ zones: ParkingZone[]; slots: ParkingSlot[] }>(
          `/api/manager/locations/${locId}/slots`
        );
        setZones(res.zones);
        setSlots(res.slots);
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Unable to load facility slots.', 'error');
      }
    },
    [notify]
  );

  useEffect(() => {
    void loadDashboardAndAll();
  }, [loadDashboardAndAll]);

  useEffect(() => {
    if (selectedLocId) {
      void loadSlotsForLocation(selectedLocId);
    }
  }, [selectedLocId, loadSlotsForLocation]);

  // The Ctrl+K quick switcher can change the active facility from anywhere.
  useEffect(() => {
    const handler = (event: Event) => {
      const locationId = Number((event as CustomEvent<{ locationId?: number }>).detail?.locationId);
      if (Number.isInteger(locationId)) setSelectedLocId(locationId);
    };
    window.addEventListener('slotix:select-facility', handler);
    return () => window.removeEventListener('slotix:select-facility', handler);
  }, []);

  // Load camera events when a camera is selected
  useEffect(() => {
    if (selectedCameraId) {
      void apiRequest<{ events: CctvEventRecord[] }>(`/api/cctv-events?cameraId=${selectedCameraId}`)
        .then((res) => setCameraEvents(res.events))
        .catch(() => setCameraEvents([]));
    } else {
      setCameraEvents([]);
    }
  }, [selectedCameraId]);

  // True while at least one assigned camera is enabled for scanning, or the
  // ANPR worker reports a live stream. Used to start the live plate poll.
  const anyCameraScanning =
    cameras.some((cam) => cam.enabled) ||
    Object.values(workerCameras).some((worker) => worker.online && worker.state === 'streaming');

  // Live plate poll (2 s): new reads from anpr_worker appear without a page
  // refresh. Runs only while a camera is active/scanning; stops on unmount.
  useEffect(() => {
    if (!anyCameraScanning) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void apiRequest<{ events: CctvEventRecord[] }>('/api/cctv-events')
        .then((res) => {
          setCctvEvents(res.events);
          window.dispatchEvent(new CustomEvent('slotix:telemetry-sync'));
        })
        .catch(() => undefined);
      void apiRequest<{ cameras: WorkerCameraStatus[] }>('/api/anpr/worker/status')
        .then((res) => {
          const map: Record<number, WorkerCameraStatus> = {};
          for (const row of res.cameras ?? []) map[row.cameraId] = row;
          setWorkerCameras(map);
        })
        .catch(() => undefined);
      if (selectedCameraId) {
        void apiRequest<{ events: CctvEventRecord[] }>(
          `/api/cctv-events?cameraId=${selectedCameraId}`
        )
          .then((res) => setCameraEvents(res.events))
          .catch(() => undefined);
      }
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [selectedCameraId, anyCameraScanning]);

  const handleSlotOverride = async (
    slot: ParkingSlot,
    nextStatus: 'available' | 'occupied' | 'reserved' | 'maintenance'
  ) => {
    setBusyKey(`slot-${slot.id}`);
    try {
      await apiRequest(`/api/manager/slots/${slot.id}`, {
        method: 'PATCH',
        body: {
          operationalStatus: nextStatus,
          overrideReason: `Manual operator status change to ${nextStatus}`,
        },
      });
      notify(`Slot ${slot.slotCode} updated to ${nextStatus}.`, 'success');
      if (selectedLocId) await loadSlotsForLocation(selectedLocId);
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update slot.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddSlots = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLocId) {
      notify('Select an assigned facility first.', 'error');
      return;
    }
    const zoneId = newSlotZoneId || (zones[0] ? String(zones[0].id) : '');
    if (!zoneId) {
      notify('Create a zone for this facility before adding slots.', 'error');
      return;
    }
    setBusyKey('add-slots');
    try {
      const res = await apiRequest<{ slots: Array<{ slotCode: string }> }>('/api/manager/ops/slots', {
        method: 'POST',
        body: {
          zoneId: Number(zoneId),
          vehicleType: newSlotVehicleType,
          count: Number(newSlotCount) || 1,
          prefix: newSlotPrefix.trim() || undefined,
        },
      });
      notify(
        `Added ${res.slots.length} slot(s): ${res.slots.map((s) => s.slotCode).join(', ')}`,
        'success'
      );
      setNewSlotPrefix('');
      setNewSlotCount('1');
      await loadSlotsForLocation(selectedLocId);
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to add slots.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerifyEntry = async (bookingId: number) => {
    setBusyKey(`m-entry-${bookingId}`);
    try {
      await apiRequest(`/api/manager/bookings/${bookingId}/verify-entry`, { method: 'POST' });
      notify('Gate entry verified and session activated.', 'success');
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to verify entry.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerifyExit = async (sessionId: number) => {
    setBusyKey(`m-exit-${sessionId}`);
    try {
      await apiRequest(`/api/manager/sessions/${sessionId}/verify-exit`, { method: 'POST' });
      notify('Gate exit verified and parking slot freed.', 'success');
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to verify exit.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleVerifyQrPass = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = qrInput.trim();
    if (!token) {
      notify('Paste or scan a signed SLXQR1 QR pass token first.', 'error');
      return;
    }
    setBusyKey('m-qr-verify');
    try {
      const res = await apiRequest<{
        verified: boolean;
        action: 'entry' | 'exit';
        booking: { id: number };
        session: { id: number };
        actualDurationMinutes?: number;
        overstayChargeCents?: number;
      }>('/api/qr/verify', {
        method: 'POST',
        body: {
          token,
          ...(selectedLocId ? { expectedLocationId: selectedLocId } : {}),
          ...(qrPurpose !== 'auto' ? { expectedPurpose: qrPurpose } : {}),
        },
      });
      setQrResult({
        action: res.action,
        bookingId: res.booking.id,
        sessionId: res.session.id,
        actualDurationMinutes: res.actualDurationMinutes,
        overstayChargeCents: res.overstayChargeCents,
      });
      setQrInput('');
      notify(
        res.action === 'entry'
          ? `Gate QR verified: entry started session #${res.session.id}.`
          : `Gate QR verified: exit completed (${res.actualDurationMinutes ?? 0} min).`,
        'success'
      );
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      setQrResult(null);
      notify(err instanceof Error ? err.message : 'QR pass verification failed.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleReviewCctvEvent = async (eventId: number, decision: 'confirmed' | 'dismissed' | 'escalated') => {
    setBusyKey(`review-${eventId}`);
    try {
      await apiRequest(`/api/manager/cctv/events/${eventId}/review`, {
        method: 'PATCH',
        body: {
          reviewStatus: decision,
          reviewNotes: `Operator marked event as ${decision}`,
        },
      });
      notify(`Detection event marked ${decision}.`, 'success');
      await loadDashboardAndAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Review update failed.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLocId) return;
    setBusyKey('create-report');
    try {
      await apiRequest('/api/manager/reports', {
        method: 'POST',
        body: {
          locationId: selectedLocId,
          reportType,
          title: reportTitle,
          summary: reportSummary,
        },
      });
      setReportTitle('');
      setReportSummary('');
      notify('Operational report logged with live slot metrics.', 'success');
      await loadDashboardAndAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Unable to save report.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  // Camera CRUD handlers
  const handleCreateCamera = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey('create-camera');
    try {
      const res = await apiRequest<{ camera: CameraRecord }>('/api/cameras', {
        method: 'POST',
        body: {
          name: newCamera.name,
          rtspUrl: newCamera.rtspUrl || undefined,
          username: newCamera.username.trim() || undefined,
          password: newCamera.username.trim() ? newCamera.password : undefined,
          locationId: Number(newCamera.locationId),
          zoneId: newCamera.zoneId ? Number(newCamera.zoneId) : null,
          direction: newCamera.direction,
          enabled: newCamera.enabled,
          sourceType: newCamera.sourceType,
        },
      });
      notify(`Camera "${res.camera.name}" created and scanning started.`, 'success');
      resetNewCamera('rtsp');
      setShowCameraForm(false);
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to create camera.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpdateCamera = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCameraId) return;
    setBusyKey('update-camera');
    try {
      await apiRequest(`/api/cameras/${selectedCameraId}`, {
        method: 'PATCH',
        body: {
          name: selectedCamera?.name,
          rtspUrl: selectedCamera?.rtspUrl,
          direction: selectedCamera?.direction,
          enabled: selectedCamera?.enabled,
        },
      });
      notify('Camera updated.', 'success');
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to update camera.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  /** Saves the camera's RTSP sign-in (401-protected streams). */
  const handleSaveCameraCredentials = async () => {
    if (!selectedCameraId) return;
    setBusyKey('save-camera-creds');
    try {
      const res = await apiRequest<{ camera: CameraRecord }>(`/api/cameras/${selectedCameraId}`, {
        method: 'PATCH',
        body: {
          username: credUsername.trim(),
          ...(credPassword ? { password: credPassword } : {}),
        },
      });
      setSelectedCamera((prev) => (prev ? { ...prev, ...res.camera } : res.camera));
      setCredPassword('');
      notify('Camera sign-in saved. Test the stream to confirm the connection.', 'success');
      await loadDashboardAndAll();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save camera sign-in.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteCamera = async (cameraId: number) => {
    if (!confirm('Delete this camera and stop its scanning?')) return;
    setBusyKey(`delete-camera-${cameraId}`);
    try {
      await apiRequest(`/api/cameras/${cameraId}`, { method: 'DELETE' });
      notify('Camera deleted.', 'success');
      setSelectedCameraId(null);
      setSelectedCamera(null);
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to delete camera.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestCameraStream = async (cameraId: number) => {
    setBusyKey(`test-camera-${cameraId}`);
    try {
      await apiRequest(`/api/cameras/${cameraId}/test`, { method: 'POST' });
      notify('RTSP stream test successful - frame captured.', 'success');
      setLatestFrameSuccess(true);
      setTimeout(() => setLatestFrameSuccess(false), 3000);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'RTSP stream test failed.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAttachVideo = async (cameraId: number) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'video/*';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setBusyKey(`video-camera-${cameraId}`);
      try {
        const headers = await getAuthHeaders();
        const form = new FormData();
        form.append('video', file);
        const res = await fetch(`/api/cameras/${cameraId}/video`, { method: 'POST', headers, body: form });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new Error((data && typeof data.error === 'string' && data.error) || `Upload failed (${res.status})`);
        }
        notify('Uploaded ANPR video attached. ANPR scanning will use it.', 'success');
        await loadDashboardAndAll();
        onDataMutated();
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Video upload failed.', 'error');
      } finally {
        setBusyKey(null);
      }
    };
    input.click();
  };

  const handleDetachVideo = async (cameraId: number) => {
    setBusyKey(`video-camera-${cameraId}`);
    try {
      await apiRequest(`/api/cameras/${cameraId}/video`, { method: 'DELETE' });
                notify('Uploaded video removed.', 'success');
      await loadDashboardAndAll();
      onDataMutated();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to remove video.', 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const sectionMeta: Record<ManagerSection, { label: string; icon: React.ComponentType<{ className?: string }> }> = {
    dashboard: { label: 'Location Dashboard', icon: LayoutDashboard },
    slots: { label: 'Slots & Operations', icon: Grid3X3 },
    bookings: { label: 'Bookings & Vehicles', icon: Building2 },
    cctv: { label: 'RTSP Cameras & ANPR', icon: Camera },
    finance: { label: 'Financial Operations', icon: CreditCard },
    reports: { label: 'Reports & Analytics', icon: BarChart3 },
    overstay: { label: 'Overstay Monitoring', icon: AlertTriangle },
    conflicts: { label: 'Occupancy & Slot Conflicts', icon: Grid3X3 },
    requests: { label: 'Disputes & Requests', icon: LifeBuoy },
  };
  const ActiveSectionIcon = sectionMeta[section].icon;

  const assignedLocations = dashboard?.locations || [];

  // Newest plate read per camera, so each camera card shows a live badge even
  // when the detail drawer is closed. Built from the 2-second poll.
  const latestPlateByCamera = new Map<
    number,
    { plate: string; at: string; fresh: boolean }
  >();
  for (const event of cctvEvents) {
    const cameraId = Number(event.sourceCameraId);
    if (!Number.isInteger(cameraId) || !event.plateText) continue;
    if (latestPlateByCamera.has(cameraId)) continue;
    latestPlateByCamera.set(cameraId, {
      plate: event.plateText,
      at: event.eventTimestamp,
      fresh: Date.now() - new Date(event.eventTimestamp).getTime() < 30_000,
    });
  }

  // Demo reads lead the ROI strip so a rehearsal never shows an empty feed.
  const roiDetections: RoiDetection[] = [
    ...demoDetections.map<RoiDetection>((row) => ({
      id: row.id,
      plateText: row.plateText,
      confidence: row.confidence,
      timestamp: row.timestamp,
      cameraName: row.cameraName,
      cropEventId: null,
    })),
    ...cctvEvents
      .filter((event) => Boolean(event.plateText))
      .slice(0, 12)
      .map<RoiDetection>((event) => ({
        id: `event-${event.id}`,
        plateText: event.plateText ?? '',
        confidence: event.confidence ?? 0,
        timestamp: event.eventTimestamp,
        cameraName: event.cameraName ?? event.sourceCameraId,
        cropEventId: event.id,
      })),
  ];

  return (
    <div key={section} className="flex-1 flex flex-col min-h-[calc(100vh-57px)] bg-transparent slotix-page-in">
      {/* Main Panel */}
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
              Scoped strictly to your {assignedLocations.length} assigned parking{' '}
              {assignedLocations.length === 1 ? 'facility' : 'facilities'}
              {assignedLocations.length > 0 && (
                <span className="ml-2 font-mono text-[#1CD4C6]">
                  ({assignedLocations.map((l) => l.code).join(' · ')})
                </span>
              )}
            </p>
          </div>
          {/* Ops panels own their own data load, so only one refresh control is shown. */}
          {!['overstay', 'conflicts', 'requests'].includes(section) && (
            <button
              type="button"
              onClick={() => void loadDashboardAndAll()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#32383B] bg-[#111A1E] hover:border-[#3C4A50] px-3 py-2 text-xs font-medium text-[#DCE6E9] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#1CD4C6]' : ''}`} />
              Refresh
            </button>
          )}
        </div>

        {/* 1. LOCATION DASHBOARD */}
        {section === 'dashboard' && !dashboard && loading && (
          <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((key) => (
              <SkeletonBlock key={key} className="h-[118px]" />
            ))}
          </div>
        )}

        {section === 'dashboard' && dashboard && (
          <ManagerDashboardPanels
            summary={dashboard.summary}
            locations={dashboard.locations}
            bookings={bookings}
            ops={opsSnapshot}
            analytics={analyticsSnapshot}
            camerasCount={cameras.length}
            liveEvents={cctvEvents}
            onSelectSection={(next) => onSelectSection?.(next)}
          />
        )}

        {/* 2. SLOTS & PARKING MANAGEMENT */}
        {section === 'slots' && (
          <div className="space-y-5">
            {assignedLocations.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                {assignedLocations.map((loc) => (
                  <button
                    key={loc.id}
                    type="button"
                    onClick={() => setSelectedLocId(loc.id)}
                    className={`rounded-lg px-3.5 py-2 text-xs font-semibold border transition-colors cursor-pointer ${
                      selectedLocId === loc.id
                        ? 'bg-[#15B8AB] text-[#0B1215] border-[#1CD4C6]'
                        : 'bg-[#111A1E] border-[#222A2E] text-[#B7C4C9] hover:border-[#3C4A50]'
                    }`}
                  >
                    {loc.code} · {loc.name}
                  </button>
                ))}
              </div>
            )}

            {selectedLocId && (
              <form
                onSubmit={handleAddSlots}
                className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 flex flex-col lg:flex-row lg:items-end gap-3"
              >
                <div className="flex items-center gap-2 lg:w-48 shrink-0">
                  <Plus className="w-4 h-4 text-[#1CD4C6]" />
                  <span className="text-xs font-semibold text-[#F2F6F8]">Add extra slots</span>
                </div>
                <label className="text-[11px] text-[#8B9BA3] flex-1 min-w-[140px]">
                  Zone / floor
                  <select
                    value={newSlotZoneId}
                    onChange={(e) => setNewSlotZoneId(e.target.value)}
                    className="mt-1 w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                  >
                    {zones.map((zone) => (
                      <option key={zone.id} value={zone.id}>
                        {zone.name} · {zone.floor}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] text-[#8B9BA3]">
                  Vehicle type
                  <select
                    value={newSlotVehicleType}
                    onChange={(e) =>
                      setNewSlotVehicleType(e.target.value as 'car' | 'suv' | 'motorcycle')
                    }
                    className="mt-1 w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                  >
                    <option value="car">Car</option>
                    <option value="suv">SUV</option>
                    <option value="motorcycle">Motorcycle</option>
                  </select>
                </label>
                <label className="text-[11px] text-[#8B9BA3] w-28">
                  How many
                  <input
                    type="number"
                    min="1"
                    max="20"
                    value={newSlotCount}
                    onChange={(e) => setNewSlotCount(e.target.value)}
                    className="mt-1 w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                  />
                </label>
                <label className="text-[11px] text-[#8B9BA3] w-32">
                  Code prefix
                  <input
                    value={newSlotPrefix}
                    onChange={(e) => setNewSlotPrefix(e.target.value)}
                    placeholder="auto"
                    className="mt-1 w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                  />
                </label>
                <button
                  type="submit"
                  disabled={busyKey === 'add-slots' || zones.length === 0}
                  className="rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-4 py-2 text-xs font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
                >
                  {busyKey === 'add-slots' ? 'Adding…' : 'Add slots'}
                </button>
              </form>
            )}

            {/* Filter toolbar: status pills and a quick bay search. */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label="Filter bays by status"
                className="inline-flex items-center gap-1 rounded-lg border border-white/[0.07] bg-[#111A1E] p-1"
              >
                {(['all', 'available', 'occupied', 'reserved'] as const).map((status) => {
                  const active = slotStatusFilter === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      onClick={() => setSlotStatusFilter(status)}
                      aria-pressed={active}
                      className="relative rounded-md px-2.5 py-1.5 text-[11px] font-medium capitalize slotix-press cursor-pointer"
                    >
                      {active && (
                        <motion.span
                          layoutId="slot-status-filter"
                          transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                          className="absolute inset-0 rounded-md border border-[#1CD4C6]/30 bg-[#1CD4C6]/10"
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className={`relative z-10 ${
                          active ? 'text-[#1CD4C6]' : 'text-[#8B9BA3]'
                        }`}
                      >
                        {status}
                      </span>
                    </button>
                  );
                })}
              </div>
              <input
                type="search"
                value={slotQuery}
                onChange={(e) => setSlotQuery(e.target.value)}
                placeholder="Search bay code…"
                aria-label="Search bays by code"
                className="w-full rounded-lg border border-white/[0.07] bg-[#111A1E] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75] sm:w-56"
              />
            </div>

            {zones.map((zone) => {
              const query = slotQuery.trim().toLowerCase();
              const zoneSlots = slots.filter(
                (s) =>
                  s.zoneId === zone.id &&
                  (slotStatusFilter === 'all' || displaySlotStatus(s) === slotStatusFilter) &&
                  (!query || s.slotCode.toLowerCase().includes(query))
              );
              return (
                <div key={zone.id} className="rounded-xl border border-white/[0.07] bg-[#111A1E] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-white">{zone.name} · {zone.floor}</h2>
                    <span className="text-xs text-[#8B9BA3] tabular-nums">
                      {zoneSlots.filter((s) => s.operationalStatus === 'available').length} / {zoneSlots.length} available
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-3">
                    {zoneSlots.map((slot) => {
                      const displayStatus = displaySlotStatus(slot);
                      const tone =
                        displayStatus === 'available'
                          ? { dot: 'bg-[#1CD4C6]', text: 'text-[#1CD4C6]' }
                          : displayStatus === 'occupied'
                            ? { dot: 'bg-amber-400', text: 'text-amber-300' }
                            : displayStatus === 'reserved'
                              ? { dot: 'bg-[#8B9BA3]', text: 'text-[#B7C4C9]' }
                              : { dot: 'bg-[#5C6D75]', text: 'text-[#5C6D75]' };
                      return (
                        <motion.button
                          key={slot.id}
                          type="button"
                          whileTap={{ scale: 0.985 }}
                          onClick={() => setInspectedSlot(slot)}
                          className="obs-interactive group rounded-lg border border-white/[0.07] bg-[#111A1E] p-3 text-left hover:border-white/[0.13] hover:bg-[#162228] cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="obs-mono text-sm font-bold text-[#F2F6F8]">
                              {slot.slotCode}
                            </span>
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone.dot}`}
                              aria-hidden="true"
                            />
                          </div>
                          <div className="mt-2 flex items-center justify-between gap-2 text-[10px]">
                            <span className="uppercase tracking-[0.06em] text-[#5C6D75]">
                              {slot.vehicleType}
                            </span>
                            <span className={`font-medium capitalize ${tone.text}`}>
                              {displayStatus}
                            </span>
                          </div>
                        </motion.button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* 3. BOOKING & VEHICLE MANAGEMENT */}
        {section === 'bookings' && (
          <div className="space-y-4">
            <form onSubmit={handleVerifyQrPass} className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 flex flex-col lg:flex-row lg:items-end gap-3">
              <div className="flex-1 min-w-0">
                <label className="text-xs font-medium text-[#B7C4C9] flex items-center gap-1.5 mb-1.5">
                  <QrCode className="w-3.5 h-3.5 text-emerald-400" />
                  Gate QR Pass Verification (Signed SLXQR1 Token)
                </label>
                <input
                  type="text"
                  value={qrInput}
                  onChange={(e) => setQrInput(e.target.value)}
                  placeholder="Paste or scan SLXQR1... pass token"
                  className="w-full rounded-lg bg-[#0B1215] border border-[#222A2E] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75] focus:outline-none focus:border-emerald-500 font-mono"
                />
              </div>
              <div className="w-full lg:w-40">
                <label className="block text-[11px] text-[#8B9BA3] mb-1.5">Gate Action</label>
                <select
                  value={qrPurpose}
                  onChange={(e) => setQrPurpose(e.target.value as 'auto' | 'entry' | 'exit')}
                  className="w-full rounded-lg bg-[#0B1215] border border-[#222A2E] px-2.5 py-2 text-xs text-[#DCE6E9] focus:outline-none focus:border-emerald-500"
                >
                  <option value="auto">Auto (from token)</option>
                  <option value="entry">Entry Gate Only</option>
                  <option value="exit">Exit Gate Only</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={busyKey === 'm-qr-verify'}
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0"
              >
                <QrCode className="w-3.5 h-3.5" />
                {busyKey === 'm-qr-verify' ? 'Verifying...' : 'Verify QR Pass'}
              </button>
              {qrResult && (
                <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                  Last verified: <span className="font-semibold uppercase">{qrResult.action}</span>{' '}
                  (Booking #{qrResult.bookingId}, Session #{qrResult.sessionId}
                  {qrResult.action === 'exit' && qrResult.actualDurationMinutes !== undefined
                    ? `, ${qrResult.actualDurationMinutes} min`
                    : ''}
                  )
                </div>
              )}
            </form>

            <ManagerGateControls
              locations={assignedLocations.map((row) => ({
                id: row.id,
                name: row.name,
                code: row.code,
              }))}
              defaultLocationId={selectedLocId}
              onDone={() => {
                void loadDashboardAndAll();
                onDataMutated();
              }}
            />

            <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#222A2E] text-[#8B9BA3]">
                  <tr>
                    <th className="py-3 px-4 font-medium">Ref / Slot</th>
                    <th className="py-3 px-4 font-medium">Facility</th>
                    <th className="py-3 px-4 font-medium">Vehicle / Customer</th>
                    <th className="py-3 px-4 font-medium">Window</th>
                    <th className="py-3 px-4 font-medium">Status</th>
                    <th className="py-3 px-4 font-medium text-right">Gate Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#222A2E]/70">
                  {bookings.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-[#8B9BA3]">
                        No operational bookings recorded for your assigned locations yet.
                      </td>
                    </tr>
                  ) : (
                    bookings.map((b) => (
                      <tr key={b.id} className="hover:bg-[#222A2E]/30">
                        <td className="py-3 px-4">
                          <div className="font-mono font-bold text-[#1CD4C6]">{b.bookingRef}</div>
                          <div className="font-mono text-[11px] text-[#8B9BA3]">Slot {b.slotCode}</div>
                        </td>
                        <td className="py-3 px-4 text-[#DCE6E9]">{b.locationName}</td>
                        <td className="py-3 px-4">
                          <div className="font-mono text-white">{b.plateNumber}</div>
                          <div className="text-[11px] text-[#8B9BA3]">{b.customerName}</div>
                        </td>
                        <td className="py-3 px-4 text-[#B7C4C9] tabular-nums">
                          {formatDateTime(b.startTime)} → {formatDateTime(b.endTime)}
                        </td>
                        <td className="py-3 px-4 capitalize font-medium text-[#DCE6E9]">{b.status.replace('_', ' ')}</td>
                        <td className="py-3 px-4 text-right">
                          {b.status === 'confirmed' && (
                            <button
                              type="button"
                              disabled={busyKey === `m-entry-${b.id}`}
                              onClick={() => void handleVerifyEntry(b.id)}
                              className="inline-flex items-center gap-1 rounded bg-emerald-500 hover:bg-emerald-400 px-2.5 py-1.5 text-[11px] font-bold text-[#0B1215] cursor-pointer"
                            >
                              <LogIn className="w-3 h-3" />
                              Verify Entry
                            </button>
                          )}
                          {b.status === 'active' && b.session && (
                            <button
                              type="button"
                              disabled={busyKey === `m-exit-${b.session.id}`}
                              onClick={() => void handleVerifyExit(b.session!.id)}
                              className="inline-flex items-center gap-1 rounded bg-rose-500 hover:bg-rose-400 px-2.5 py-1.5 text-[11px] font-bold text-[#0B1215] cursor-pointer"
                            >
                              <LogOut className="w-3 h-3" />
                              Verify Exit
                            </button>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 4. RTSP CAMERAS & ANPR */}
        {section === 'cctv' && (
          <div className="space-y-5">
            {/* Camera List + CRUD */}
            <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(340px,0.6fr)] xl:items-start">
              {/* Camera List */}
              <div className="min-w-0 space-y-4 xl:order-2">
                {selectedCamera &&
                  selectedCamera.sourceType === 'video' &&
                  selectedCamera.videoOriginalName && <VideoInfoPanel cameraId={selectedCamera.id} />}
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
                    <Camera className="w-4 h-4 text-[#1CD4C6]" />
                    RTSP Cameras ({cameras.length})
                  </h2>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowCameraForm(true);
                        resetNewCamera('rtsp');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-3 py-1.5 text-xs font-bold text-[#0B1215] cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add RTSP Camera
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowCameraForm(true);
                        resetNewCamera('video');
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#32383B] bg-[#111A1E] hover:border-[#1CD4C6] px-3 py-1.5 text-xs font-semibold text-[#DCE6E9] cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Add Uploaded Video Camera
                    </button>
                  </div>
                </div>

                {/* Add Camera Form */}
                {showCameraForm && (
                  <form onSubmit={handleCreateCamera} className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-3">
                    <h3 className="text-xs font-semibold text-[#F2F6F8]">Add New RTSP Camera</h3>
                    <div className="grid gap-3">
                      <div className="grid grid-cols-2 gap-3">
                        <label className="space-y-1">
                          <span className="text-[11px] text-[#8B9BA3]">Camera Name</span>
                          <input
                            type="text"
                            value={newCamera.name}
                            onChange={(e) => setNewCamera({ ...newCamera, name: e.target.value })}
                            placeholder="Entry Gate Camera"
                            className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75]"
                            required
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-[#8B9BA3]">Location</span>
                          <select
                            value={newCamera.locationId}
                            onChange={(e) => setNewCamera({ ...newCamera, locationId: e.target.value })}
                            className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                          >
                            <option value="">Select location...</option>
                            {assignedLocations.map((loc) => (
                              <option key={loc.id} value={loc.id}>
                                {loc.name}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <label className="space-y-1">
                                                  <span className="text-[11px] text-[#8B9BA3]">Stream URL, video file or webcam</span>
                        <input
                          type="text"
                          value={newCamera.rtspUrl}
                          onChange={(e) => setNewCamera({ ...newCamera, rtspUrl: e.target.value })}
                          placeholder="rtsp://192.168.1.100:8554/live  ·  C:\\videos\\gate.mp4  ·  0"
                          className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75] font-mono"
                          required
                        />
                        <p className="text-[10px] text-[#5C6D75]">
                          Enter an RTSP address, a local .mp4 path, or a webcam number (0) for testing.
                          Spaces are removed automatically. If the app protects the stream, enter its
                          username and password below.
                        </p>
                      </label>
                      <div className="grid grid-cols-2 gap-3">
                        <label className="space-y-1">
                          <span className="text-[11px] text-[#8B9BA3]">Camera username</span>
                          <input
                            type="text"
                            value={newCamera.username}
                            onChange={(e) => setNewCamera({ ...newCamera, username: e.target.value })}
                            placeholder="(only if the stream asks for a sign-in)"
                            autoComplete="off"
                            className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75]"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-[#8B9BA3]">Camera password</span>
                          <input
                            type="password"
                            value={newCamera.password}
                            onChange={(e) => setNewCamera({ ...newCamera, password: e.target.value })}
                            placeholder="Shown in the IP Camera app"
                            autoComplete="new-password"
                            className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75]"
                          />
                        </label>
                      </div>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[#8B9BA3]">Zone (Optional)</span>
                        <select
                          value={newCamera.zoneId}
                          onChange={(e) => setNewCamera({ ...newCamera, zoneId: e.target.value })}
                          className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                        >
                          <option value="">No zone</option>
                          {zones.map((zone) => (
                            <option key={zone.id} value={zone.id}>
                              {zone.name} · {zone.floor}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[#8B9BA3]">Detection direction</span>
                        <select
                          value={newCamera.direction}
                          onChange={(e) =>
                            setNewCamera({
                              ...newCamera,
                              direction: e.target.value as 'entry' | 'exit' | 'both',
                            })
                          }
                          className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                        >
                          <option value="both">Both (plate read only)</option>
                          <option value="entry">Entry camera — opens sessions</option>
                          <option value="exit">Exit camera — closes sessions</option>
                        </select>
                        <p className="text-[10px] text-[#5C6D75]">
                          Automatic entry/exit requires a single-direction camera. A bidirectional
                          camera records plate reads for operator review instead of guessing movement.
                        </p>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={newCamera.enabled}
                          onChange={(e) => setNewCamera({ ...newCamera, enabled: e.target.checked })}
                          className="rounded border-[#32383B] bg-[#111A1E] text-[#1CD4C6]"
                        />
                        <span className="text-[11px] text-[#8B9BA3]">Enable scanning (start immediately)</span>
                      </label>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={busyKey === 'create-camera'}
                        className="rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-4 py-2 text-xs font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
                      >
                        {busyKey === 'create-camera' ? 'Creating...' : 'Create Camera'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCameraForm(false)}
                        className="rounded-lg bg-[#222A2E] hover:bg-[#32383B] px-4 py-2 text-xs font-medium text-[#DCE6E9] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}

                {/* Camera Cards */}
                {cameras.length === 0 ? (
                  <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-8 text-center text-xs text-[#8B9BA3]">
                    No RTSP cameras configured. Add a camera to start ANPR plate scanning.
                  </div>
                ) : (
                  <div className="divide-y divide-[#222A2E]/80">
                    {cameras.map((cam) => (
                      <div
                        key={cam.id}
                        className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 hover:border-[#3C4A50] cursor-pointer"
                        onClick={() => {
                          setSelectedCameraId(cam.id);
                          setSelectedCamera(cam);
                          setCredUsername(cam.username || '');
                          setCredPassword('');
                          setLatestFrameSuccess(false);
                        }}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="font-medium text-[#DCE6E9] truncate">{cam.name}</span>
                              <CameraStatusPill cam={cam} worker={workerCameras[cam.id]} />
                              {(() => {
                                const lastPlate = latestPlateByCamera.get(cam.id);
                                if (!lastPlate) return null;
                                return (
                                  <PlateBadge
                                    plate={lastPlate.plate}
                                    fresh={lastPlate.fresh}
                                    size="sm"
                                    showCopy={false}
                                    meta={formatRelativeTime(lastPlate.at)}
                                    className="shrink-0"
                                  />
                                );
                              })()}
                              <span className="rounded border border-[#32383B] bg-[#111A1E] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#8B9BA3]">
                                {cam.direction || 'both'}
                              </span>
                            </div>
                            <div className="font-mono text-[10px] text-[#5C6D75] mt-0.5 truncate">
                              {cam.sourceType === 'video'
                                ? `VIDEO: ${cam.videoOriginalName || cam.videoPath || 'uploaded video'}`
                                : cam.rtspUrl}
                            </div>
                            <div className="text-[10px] text-[#5C6D75] mt-0.5">
                              {cam.locationName} {cam.zoneName ? `· ${cam.zoneName}` : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleTestCameraStream(cam.id);
                              }}
                              disabled={busyKey === `test-camera-${cam.id}`}
                              className="inline-flex items-center gap-1 rounded border border-[#32383B] bg-[#111A1E] hover:border-[#1CD4C6] px-2 py-1 text-[10px] text-[#DCE6E9] cursor-pointer disabled:opacity-50"
                              title="Test stream"
                            >
                              <Play className="w-3 h-3" />
                              Test
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (cam.hasVideo || cam.sourceType === 'video') handleDetachVideo(cam.id);
                                else handleAttachVideo(cam.id);
                              }}
                              disabled={busyKey === `video-camera-${cam.id}`}
                              className="inline-flex items-center gap-1 rounded border border-[#32383B] bg-[#111A1E] hover:border-[#1CD4C6] px-2 py-1 text-[10px] text-[#DCE6E9] cursor-pointer disabled:opacity-50"
                              title={cam.hasVideo || cam.sourceType === 'video' ? 'Remove uploaded video' : 'Upload an ANPR video'}
                            >
                              <Plus className="w-3 h-3" />
                              {cam.hasVideo || cam.sourceType === 'video' ? 'Video' : 'Add video'}
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteCamera(cam.id);
                              }}
                              disabled={busyKey === `delete-camera-${cam.id}`}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 px-2 py-1 text-[10px] text-rose-400 cursor-pointer disabled:opacity-50"
                              title="Delete camera"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Camera Detail / Recent Scans */}
              <div className="min-w-0 space-y-4 xl:order-1">
                {selectedCamera ? (
                  <div className="space-y-4">
                    <div className="rounded-xl border border-white/[0.07] bg-[#111A1E] p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-white flex items-center gap-1.5">
                          <Camera className="w-4 h-4 text-[#1CD4C6]" />
                          {selectedCamera.name}
                        </h3>
                        <button
                          type="button"
                          onClick={() => setSelectedCameraId(null)}
                          className="inline-flex items-center gap-1 rounded border border-[#32383B] bg-[#111A1E] hover:border-[#3C4A50] px-2 py-1 text-[10px] text-[#DCE6E9] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                          Close
                        </button>
                      </div>

                      <CameraLivePreview
                        cameraId={selectedCamera.id}
                        cameraName={selectedCamera.name}
                        enabled={selectedCamera.enabled}
                        demo={{
                          active: demoEnabled,
                          plate: demoLatest?.plateText ?? null,
                          confidence: demoLatest?.confidence ?? null,
                          fps: demoMetrics.fps,
                          latencyMs: demoMetrics.latencyMs,
                          sync: demoMetrics.sync,
                        }}
                        onEnableDemo={() => setDemoEnabled(true)}
                      />

                      {/* ROI crops sit directly under the optical viewport. */}
                      <RoiPlateStrip detections={roiDetections} />

                      <div className="text-[11px] text-[#8B9BA3] space-y-1">
                        <div className="flex justify-between">
                          <span>RTSP URL</span>
                          <span className="font-mono text-[#DCE6E9] truncate max-w-[200px]">{selectedCamera.rtspUrl || '—'}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Location</span>
                          <span className="text-[#DCE6E9]">{selectedCamera.locationName}</span>
                        </div>
                        {selectedCamera.zoneName && (
                          <div className="flex justify-between">
                            <span>Zone</span>
                            <span className="text-[#DCE6E9]">{selectedCamera.zoneName}</span>
                          </div>
                        )}
                        <div className="flex justify-between items-center gap-2">
                          <span>Connection</span>
                          <CameraStatusPill cam={selectedCamera} worker={workerCameras[selectedCamera.id]} />
                        </div>
                        {(() => {
                          const state = cameraConnectionState(
                            selectedCamera,
                            workerCameras[selectedCamera.id]
                          );
                          if (state.tone === 'live') return null;
                          return (
                            <div className="rounded-md border border-amber-500/25 bg-amber-500/[0.07] px-2 py-1.5 text-[10px] leading-relaxed text-amber-200/90">
                              {state.detail}
                            </div>
                          );
                        })()}
                        <div className="flex justify-between">
                          <span>Direction</span>
                          <span className="text-[#DCE6E9] capitalize">{selectedCamera.direction || 'both'}</span>
                        </div>
                        {selectedCamera.sourceType === 'video' && selectedCamera.videoOriginalName && (
                          <div className="flex justify-between">
                            <span>Uploaded video</span>
                            <span className="text-[#DCE6E9] truncate max-w-[200px]">{selectedCamera.videoOriginalName}</span>
                          </div>
                        )}
                      </div>
                      <div className="rounded-lg border border-[#222A2E] bg-[#111A1E] p-3 space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-[#DCE6E9]">Camera sign-in</span>
                          <span
                            className={`text-[10px] font-medium ${
                              selectedCamera.hasCredentials ? 'text-emerald-400' : 'text-amber-400'
                            }`}
                          >
                            {selectedCamera.hasCredentials
                              ? `saved · ${selectedCamera.username || 'credentials set'}`
                              : 'not set'}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            value={credUsername}
                            onChange={(e) => setCredUsername(e.target.value)}
                            placeholder="Username"
                            autoComplete="off"
                            aria-label="Camera username"
                            className="rounded-lg bg-[#0B1215] border border-[#32383B] px-2.5 py-1.5 text-[11px] text-[#F2F6F8] placeholder:text-[#5C6D75]"
                          />
                          <input
                            type="password"
                            value={credPassword}
                            onChange={(e) => setCredPassword(e.target.value)}
                            placeholder="Password (leave blank to keep)"
                            autoComplete="new-password"
                            aria-label="Camera password"
                            className="rounded-lg bg-[#0B1215] border border-[#32383B] px-2.5 py-1.5 text-[11px] text-[#F2F6F8] placeholder:text-[#5C6D75]"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleSaveCameraCredentials()}
                          disabled={busyKey === 'save-camera-creds'}
                          className="w-full rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-3 py-1.5 text-[11px] font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
                        >
                          {busyKey === 'save-camera-creds' ? 'Saving…' : 'Save sign-in'}
                        </button>
                        <p className="text-[10px] text-[#5C6D75]">
                          Needed when the camera app protects its RTSP stream (401 Unauthorized).
                        </p>
                      </div>

                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleTestCameraStream(selectedCamera.id)}
                          disabled={busyKey === `test-camera-${selectedCamera.id}`}
                          className="flex-1 rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-3 py-2 text-xs font-bold text-[#0B1215] cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
                        >
                          <Play className="w-3 h-3" />
                          {busyKey === `test-camera-${selectedCamera.id}`
                            ? 'Connecting...'
                            : 'Reconnect / Test Stream'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedCamera(null)}
                          className="rounded-lg bg-[#222A2E] hover:bg-[#32383B] px-3 py-2 text-xs font-medium text-[#DCE6E9] cursor-pointer"
                        >
                          Done
                        </button>
                      </div>

                      {latestFrameSuccess && (
                        <div className="text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/30 rounded-lg px-3 py-2">
                          ✓ Frame captured successfully from RTSP stream
                        </div>
                      )}
                    </div>

                    {/* Recent Scans for this camera */}
                    <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-hidden">
                      <div className="px-4 py-3 border-b border-[#222A2E] flex items-center justify-between text-xs">
                        <span className="font-semibold text-white">Recent Plate Detections</span>
                        <span className="text-[#8B9BA3] font-mono">
                          {cameraEvents.length} detections
                        </span>
                      </div>

                      {cameraEvents.length === 0 ? (
                        <div className="p-6 text-center text-xs text-[#8B9BA3]">
                          No plate detections yet. Scanning will capture plates automatically.
                        </div>
                      ) : (
                        <div className="divide-y divide-[#222A2E]/80 max-h-[300px] overflow-y-auto">
                          {cameraEvents.map((ev) => (
                            <div key={ev.id} className="p-3 space-y-2">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-2">
                                  <span className="font-mono font-bold text-white text-sm">{ev.plateText}</span>
                                  <span
                                    className={`text-[10px] font-medium ${
                                      ev.confidence >= 0.85 ? 'text-emerald-400' : 'text-amber-400'
                                    }`}
                                  >
                                    {(ev.confidence * 100).toFixed(0)}%
                                  </span>
                                </div>
                                <div className="flex gap-1">
                                  {ev.reviewStatus === 'pending' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleReviewCctvEvent(ev.id, 'confirmed')}
                                        disabled={busyKey === `review-${ev.id}`}
                                        className="rounded border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 px-1.5 py-0.5 text-[9px] text-emerald-400 cursor-pointer disabled:opacity-50"
                                      >
                                        Confirm
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleReviewCctvEvent(ev.id, 'dismissed')}
                                        disabled={busyKey === `review-${ev.id}`}
                                        className="rounded border border-[#32383B] bg-[#111A1E] hover:bg-[#32383B] px-1.5 py-0.5 text-[9px] text-[#DCE6E9] cursor-pointer disabled:opacity-50"
                                      >
                                        Dismiss
                                      </button>
                                    </>
                                  )}
                                  {(ev.reviewStatus === 'confirmed' || ev.reviewStatus === 'dismissed') && (
                                    <span
                                      className={`text-[10px] font-medium capitalize ${
                                        ev.reviewStatus === 'confirmed' ? 'text-emerald-400' : 'text-[#5C6D75]'
                                      }`}
                                    >
                                      {ev.reviewStatus}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="text-[10px] text-[#5C6D75]">
                                {formatDateTime(ev.eventTimestamp)} · Confidence: {(ev.confidence * 100).toFixed(1)}%
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-8 text-center text-xs text-[#8B9BA3]">
                    <Camera className="w-8 h-8 text-[#32383B] mx-auto mb-3" />
                    Select a camera to view details and recent plate detections
                  </div>
                )}
              </div>
            </div>

            {/* All Recent Detections (across all cameras) */}
            {cctvEvents.length > 0 && (
              <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-hidden">
                <div className="px-4 py-3 border-b border-[#222A2E] flex items-center justify-between text-xs">
                  <span className="font-semibold text-white">All Recent Plate Detections</span>
                  <span className="text-[#8B9BA3] font-mono">{cctvEvents.length} total</span>
                </div>
                <div className="divide-y divide-[#222A2E]/80 max-h-[200px] overflow-y-auto">
                  {cctvEvents.slice(0, 20).map((ev) => (
                    <div key={ev.id} className="p-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-white">{ev.plateText}</span>
                          <span className="text-[10px] text-[#5C6D75]">{ev.locationName}</span>
                          <span className="text-[10px] text-[#5C6D75]">{ev.sourceCameraId}</span>
                        </div>
                        <div className="text-[10px] text-[#5C6D75]">
                          {(ev.confidence * 100).toFixed(0)}% confidence · {formatDateTime(ev.eventTimestamp)}
                        </div>
                      </div>
                      <span
                        className={`text-[10px] font-medium capitalize whitespace-nowrap ${
                          ev.reviewStatus === 'confirmed'
                            ? 'text-emerald-400'
                            : ev.reviewStatus === 'dismissed'
                            ? 'text-[#5C6D75]'
                            : 'text-amber-400'
                        }`}
                      >
                        {ev.reviewStatus}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 5. FINANCIAL OPERATIONS */}
        {section === 'finance' && (
          <div className="space-y-6">
            <div className="grid grid-cols-3 gap-4">
              <div className="slotix-panel rounded-xl bg-[#111A1E] border border-[#222A2E] p-4">
                <div className="text-xs text-[#8B9BA3]">Gross Revenue</div>
                <div className="font-mono text-xl font-bold text-white mt-1 tabular-nums">
                  {formatCurrency(financeSummary.grossCents)}
                </div>
              </div>
              <div className="slotix-panel rounded-xl bg-[#111A1E] border border-[#222A2E] p-4">
                <div className="text-xs text-[#8B9BA3]">Refunded</div>
                <div className="font-mono text-xl font-bold text-rose-400 mt-1 tabular-nums">
                  {formatCurrency(financeSummary.refundedCents)}
                </div>
              </div>
              <div className="slotix-panel rounded-xl bg-[#111A1E] border border-[#222A2E] p-4">
                <div className="text-xs text-[#8B9BA3]">Verified Payments</div>
                <div className="font-mono text-xl font-bold text-[#1CD4C6] mt-1 tabular-nums">
                  {financeSummary.verifiedCount}
                </div>
              </div>
            </div>

            <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#222A2E] text-xs font-semibold text-white">
                Payment Transactions
              </div>
              {transactions.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#8B9BA3]">
                  No payment transactions recorded yet.
                </div>
              ) : (
                <div className="divide-y divide-[#222A2E]/80">
                  {transactions.map((tx) => (
                    <div key={tx.id} className="p-4 flex items-center justify-between">
                      <div>
                        <div className="font-mono text-sm text-white">{tx.providerReference}</div>
                        <div className="text-[11px] text-[#8B9BA3]">
                          {tx.status} · {formatCurrency(tx.amountCents)}
                        </div>
                      </div>
                      <span
                        className={`text-[11px] font-medium capitalize ${
                          tx.status === 'verified'
                            ? 'text-emerald-400'
                            : tx.status === 'failed'
                            ? 'text-rose-400'
                            : 'text-amber-400'
                        }`}
                      >
                        {tx.status}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 5. REPORTS & ANALYTICS */}
        {section === 'reports' && (
          <div className="space-y-6">
            <ReportsAnalyticsView
              locations={assignedLocations.map((l) => ({ id: l.id, name: l.name, code: l.code }))}
            />

            <h2 className="pt-2 text-sm font-semibold text-[#F2F6F8]">Operational reports</h2>
            <form onSubmit={handleCreateReport} className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-3">
              <h3 className="text-xs font-semibold text-[#F2F6F8]">Create Operational Report</h3>
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] text-[#8B9BA3]">Report Type</span>
                  <select
                    value={reportType}
                    onChange={(e) => setReportType(e.target.value as typeof reportType)}
                    className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8]"
                  >
                    <option value="shift_handover">Shift Handover</option>
                    <option value="daily_summary">Daily Summary</option>
                    <option value="occupancy_audit">Occupancy Audit</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[#8B9BA3]">Title</span>
                  <input
                    type="text"
                    value={reportTitle}
                    onChange={(e) => setReportTitle(e.target.value)}
                    placeholder="Morning Shift Summary"
                    className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75]"
                  />
                </label>
              </div>
              <label className="space-y-1">
                <span className="text-[11px] text-[#8B9BA3]">Summary</span>
                <textarea
                  value={reportSummary}
                  onChange={(e) => setReportSummary(e.target.value)}
                  placeholder="Key observations, metrics, and recommendations..."
                  rows={3}
                  className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-xs text-[#F2F6F8] placeholder:text-[#5C6D75] resize-none"
                />
              </label>
              <button
                type="submit"
                disabled={busyKey === 'create-report' || !selectedLocId }
                className="rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-4 py-2 text-xs font-bold text-[#0B1215] cursor-pointer disabled:opacity-50"
              >
                {busyKey === 'create-report' ? 'Creating...' : 'Create Report'}
              </button>
            </form>

            <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] overflow-hidden">
              <div className="px-4 py-3 border-b border-[#222A2E] text-xs font-semibold text-white">
                Reports
              </div>
              {reports.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#8B9BA3]">
                  No reports created yet.
                </div>
              ) : (
                <div className="divide-y divide-[#222A2E]/80">
                  {reports.map((report) => (
                    <div key={report.id} className="p-4">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-sm font-semibold text-white">{report.title}</div>
                          <div className="text-[11px] text-[#8B9BA3]">
                            {report.reportType.replace('_', ' ')} · {formatDateTime(report.createdAt)}
                          </div>
                        </div>
                        <span className="text-[11px] text-[#8B9BA3]">{report.locationName}</span>
                      </div>
                      <div className="text-xs text-[#B7C4C9] mt-2 line-clamp-3">{report.summary}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        

        {/* 6. OVERSTAY MONITORING */}
        {section === 'overstay' && (
          <ManagerOverstayPanel
            locations={assignedLocations.map((l) => ({
              id: l.id,
              code: l.code,
              name: l.name,
            }))}
          />
        )}

        {/* 7. OCCUPANCY & SLOT CONFLICTS */}
        {section === 'conflicts' && (
          <ManagerConflictsPanel
            locations={assignedLocations.map((l) => ({
              id: l.id,
              code: l.code,
              name: l.name,
            }))}
          />
        )}

        {/* 8. REQUESTS */}
        {section === 'requests' && (
          <ManagerRequestsPanel
            locations={assignedLocations.map((l) => ({
              id: l.id,
              code: l.code,
              name: l.name,
            }))}
          />
        )}
            </main>

      {/* Parking bay inspector: a slide-over that keeps status changes deliberate. */}
      <AnimatePresence>
        {inspectedSlot && (
          <motion.div
            className="fixed inset-0 z-[60] flex justify-end"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          >
            <button
              type="button"
              aria-label="Close bay inspector"
              onClick={() => setInspectedSlot(null)}
              className="absolute inset-0 bg-[#05090B]/60 backdrop-blur-[2px] cursor-default"
            />
            <motion.aside
              role="dialog"
              aria-modal="true"
              aria-label={`Parking bay ${inspectedSlot.slotCode}`}
              initial={{ x: 32, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: 32, opacity: 0 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex h-full w-full max-w-[360px] flex-col border-l border-white/[0.08] bg-[#111A1E] p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="obs-label">Parking bay</div>
                  <div className="obs-mono mt-1 text-2xl font-bold text-[#F2F6F8]">
                    {inspectedSlot.slotCode}
                  </div>
                  <div className="mt-1 text-[11px] capitalize text-[#8B9BA3]">
                    {inspectedSlot.vehicleType} · {inspectedSlot.operationalStatus}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectedSlot(null)}
                  className="rounded-lg border border-white/[0.08] bg-[#162228] p-1.5 text-[#8B9BA3] hover:text-[#F2F6F8] cursor-pointer"
                  aria-label="Close"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>

              <div className="mt-4 rounded-lg border border-white/[0.05] bg-[#0B1215]/40 px-3 py-1.5">
                <div className="flex items-center justify-between border-b border-white/[0.05] py-1.5 text-[11px]">
                  <span className="obs-label text-[10px]">Zone</span>
                  <span className="obs-mono text-[#DCE6E9]">
                    {zones.find((zone) => zone.id === inspectedSlot.zoneId)?.name ||
                      `Zone ${inspectedSlot.zoneId}`}
                  </span>
                </div>
                <div className="flex items-center justify-between border-b border-white/[0.05] py-1.5 text-[11px]">
                  <span className="obs-label text-[10px]">Facility</span>
                  <span className="obs-mono text-[#DCE6E9]">
                    {assignedLocations.find((l) => l.id === inspectedSlot.locationId)?.code || '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between py-1.5 text-[11px]">
                  <span className="obs-label text-[10px]">Status</span>
                  <span className="font-medium capitalize text-[#DCE6E9]">
                    {inspectedSlot.operationalStatus}
                  </span>
                </div>
              </div>

              <div className="mt-4">
                <div className="obs-label mb-2">Set operational status</div>
                <div className="grid grid-cols-2 gap-2">
                  {(['available', 'occupied', 'reserved', 'maintenance'] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      disabled={
                        busyKey === `slot-${inspectedSlot.id}` ||
                        inspectedSlot.operationalStatus === status
                      }
                      onClick={() => void handleSlotOverride(inspectedSlot, status)}
                      className={`slotix-press rounded-lg border px-2.5 py-2 text-[11px] font-medium capitalize cursor-pointer disabled:opacity-45 ${
                        inspectedSlot.operationalStatus === status
                          ? 'border-[#1CD4C6]/40 bg-[#1CD4C6]/[0.08] text-[#1CD4C6]'
                          : 'border-[#222A2E] bg-[#162228] text-[#B7C4C9] hover:border-white/[0.13]'
                      }`}
                    >
                      {status}
                    </button>
                  ))}
                </div>
              </div>

              <p className="mt-auto pt-4 text-[9.5px] leading-relaxed text-[#5C6D75]">
                Manual overrides are logged with the operator reason. Gate and ANPR events
                keep running in the background.
              </p>
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
