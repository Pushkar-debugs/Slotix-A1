import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bike,
  Building2,
  Calendar,
  Car,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Wrench,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../components/Toast';
import { ActionButton, SkeletonBlock } from '../../components/ui/SlotixUI';
import {
  BookingRecord,
  EvaluatedSlot,
  ParkingLocation,
  Vehicle,
} from '../../types/slotix';
import {
  openRazorpayTestCheckout,
  RazorpayOrderPublicData,
} from '../../lib/razorpayCheckout';
import {
  buildGoogleMapsNavigationUrl,
  formatCurrency,
  formatDateTime,
} from '../../utils/format';
import { ParkingFloorVisualPanel } from './ParkingFloorVisualPanel';

interface TimeslotOption {
  hour: number;
  label: string;
  startTime: string;
  endTime: string;
  availableSlots: number;
  totalEligibleSlots: number;
  status: 'available' | 'past' | 'full';
}

interface CheckoutSnapshot {
  locationName: string;
  locationCode: string;
  locationLat: number;
  locationLng: number;
  slotCode: string;
  floor: string;
  zoneName: string;
  plateNumber: string;
  vehicleLabel: string;
}

interface ParkingBookingDashboardProps {
  initialLocationId?: number | null;
  refreshTrigger: number;
  onBackToMap: () => void;
  onBookingCompleted: () => void;
  onRequestAuth: () => void;
}

const DURATION_CHOICES = [1, 2, 3, 4, 6, 12] as const;

function toLocalDateStr(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function getSlotVisualStatus(
  slot: EvaluatedSlot,
  isSelected: boolean
): 'selected' | 'available' | 'reserved' | 'occupied' | 'maintenance' {
  if (isSelected) return 'selected';
  if (slot.operationalStatus === 'maintenance') return 'maintenance';
  if (slot.bookable) return 'available';
  const reason = (slot.unavailableReason || '').toLowerCase();
  if (slot.operationalStatus === 'reserved' || reason.includes('reserved')) {
    return 'reserved';
  }
  return 'occupied';
}

export function ParkingBookingDashboard({
  initialLocationId,
  refreshTrigger,
  onBackToMap,
  onBookingCompleted,
  onRequestAuth,
}: ParkingBookingDashboardProps) {
  const { profile } = useAuth();
  const { notify } = useToast();

  // Live facilities from PostgreSQL
  const [locations, setLocations] = useState<ParkingLocation[]>([]);
  const [loadingLocations, setLoadingLocations] = useState(true);
  const [selectedLocationId, setSelectedLocationId] = useState<number | null>(
    initialLocationId ?? null
  );

  // Date, timeslot, and duration state (re-evaluated on refreshTrigger so midnight rollovers stay accurate)
  const todayStr = useMemo(() => toLocalDateStr(new Date()), [refreshTrigger]);
  const tomorrowStr = useMemo(
    () => toLocalDateStr(new Date(Date.now() + 24 * 3600_000)),
    [refreshTrigger]
  );
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [durationHours, setDurationHours] = useState<number>(2);
  const [useInstantNow, setUseInstantNow] = useState<boolean>(true);
  const [timeslots, setTimeslots] = useState<TimeslotOption[]>([]);
  const [loadingTimeslots, setLoadingTimeslots] = useState(false);
  const [selectedTimeslotHour, setSelectedTimeslotHour] = useState<number | null>(null);

  // Live slots, server pricing, & floor selector
  const [slots, setSlots] = useState<EvaluatedSlot[]>([]);
  const [livePricing, setLivePricing] = useState<{ hourlyRateCents: number; currency: string } | null>(
    null
  );
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [activeFloor, setActiveFloor] = useState<string>('');
  const [selectedSlotId, setSelectedSlotId] = useState<number | null>(null);

  // Driver vehicles
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState<number | null>(null);
  const [showAddVehicle, setShowAddVehicle] = useState(false);
  const [newPlate, setNewPlate] = useState('');
  const [newType, setNewType] = useState<'car' | 'suv' | 'motorcycle'>('car');
  const [newMake, setNewMake] = useState('');
  const [newModel, setNewModel] = useState('');
  const [newColor, setNewColor] = useState('Obsidian Grey');
  const [savingVehicle, setSavingVehicle] = useState(false);

  // Booking checkout / confirmation overlay state
  const [submitting, setSubmitting] = useState(false);
  const [cancellingHold, setCancellingHold] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutStep, setCheckoutStep] = useState<'idle' | 'payment' | 'confirmed'>('idle');
  const [pendingBooking, setPendingBooking] = useState<BookingRecord | null>(null);
  const [paymentOrder, setPaymentOrder] = useState<RazorpayOrderPublicData | null>(null);
  const [checkoutSnapshot, setCheckoutSnapshot] = useState<CheckoutSnapshot | null>(null);
  const [signedQrPass, setSignedQrPass] = useState<{
    token: string;
    issuedAt: string;
    expiresAt: string;
  } | null>(null);
  const [qrPassError, setQrPassError] = useState<string | null>(null);
  const [loadingQrPass, setLoadingQrPass] = useState(false);

  // Synchronous request/submission locks to prevent duplicate submissions & stale overwrites
  const bookingInFlightRef = useRef(false);
  const paymentInFlightRef = useRef(false);
  const cancelInFlightRef = useRef(false);
  const availabilityReqIdRef = useRef(0);
  const timeslotsReqIdRef = useRef(0);

  // Sync external initialLocationId when arriving from Discover Map
  useEffect(() => {
    if (initialLocationId) {
      setSelectedLocationId(initialLocationId);
    }
  }, [initialLocationId]);

  // 1. Load live parking facilities from PostgreSQL
  const loadLocations = useCallback(async () => {
    setLoadingLocations(true);
    try {
      const data = await apiRequest<{ locations: ParkingLocation[] }>('/api/locations', {
        auth: false,
      });
      const activeOnly = data.locations.filter((l) => l.status === 'active');
      const list = activeOnly.length > 0 ? activeOnly : data.locations;
      setLocations(list);
      setSelectedLocationId((prev) => {
        if (prev && list.some((l) => l.id === prev)) return prev;
        return list[0]?.id ?? null;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load parking facilities.');
    } finally {
      setLoadingLocations(false);
    }
  }, []);

  useEffect(() => {
    void loadLocations();
  }, [loadLocations, refreshTrigger]);

  const activeLocation = useMemo(
    () => locations.find((l) => l.id === selectedLocationId) || null,
    [locations, selectedLocationId]
  );

  // 2. Load authenticated user's vehicles
  const loadVehicles = useCallback(async () => {
    if (!profile) {
      setVehicles([]);
      setSelectedVehicleId(null);
      return;
    }
    try {
      const data = await apiRequest<{ vehicles: Vehicle[] }>('/api/vehicles');
      setVehicles(data.vehicles);
      if (data.vehicles.length > 0) {
        const def = data.vehicles.find((v) => v.isDefault) || data.vehicles[0];
        setSelectedVehicleId((prev) =>
          prev && data.vehicles.some((v) => v.id === prev) ? prev : def.id
        );
      } else {
        setShowAddVehicle(true);
      }
    } catch (err) {
      console.error('Failed to load vehicles:', err);
    }
  }, [profile]);

  useEffect(() => {
    void loadVehicles();
  }, [loadVehicles]);

  const selectedVehicle = useMemo(
    () => vehicles.find((v) => v.id === selectedVehicleId) || null,
    [vehicles, selectedVehicleId]
  );

  // 3. Load real PostgreSQL hourly timeslots for selected facility, date & duration
  const loadTimeslots = useCallback(async () => {
    if (!activeLocation) return;
    const reqId = ++timeslotsReqIdRef.current;
    setLoadingTimeslots(true);
    try {
      const params = new URLSearchParams({
        date: selectedDate,
        durationHours: String(durationHours),
        tzOffsetMinutes: String(new Date().getTimezoneOffset()),
      });
      if (selectedVehicle?.vehicleType) {
        params.set('vehicleType', selectedVehicle.vehicleType);
      }
      const data = await apiRequest<{ timeslots: TimeslotOption[] }>(
        `/api/locations/${activeLocation.id}/timeslots?${params.toString()}`,
        { auth: false }
      );
      if (reqId !== timeslotsReqIdRef.current) return;
      setTimeslots(data.timeslots);

      if (selectedDate !== todayStr) {
        setUseInstantNow(false);
        setSelectedTimeslotHour((prev) => {
          if (prev !== null && data.timeslots.some((t) => t.hour === prev && t.status === 'available')) {
            return prev;
          }
          const firstAvail = data.timeslots.find((t) => t.status === 'available');
          return firstAvail ? firstAvail.hour : null;
        });
      } else if (!useInstantNow) {
        setSelectedTimeslotHour((prev) => {
          if (prev !== null && data.timeslots.some((t) => t.hour === prev && t.status === 'available')) {
            return prev;
          }
          const firstAvail = data.timeslots.find((t) => t.status === 'available');
          return firstAvail ? firstAvail.hour : null;
        });
      }
    } catch (err) {
      if (reqId !== timeslotsReqIdRef.current) return;
      console.error('Failed to load timeslots:', err);
    } finally {
      if (reqId === timeslotsReqIdRef.current) {
        setLoadingTimeslots(false);
      }
    }
  }, [activeLocation, selectedDate, durationHours, selectedVehicle?.vehicleType, todayStr, useInstantNow]);

  useEffect(() => {
    void loadTimeslots();
  }, [loadTimeslots, refreshTrigger]);

  // Compute authoritative startTime & endTime from chosen date/timeslot/duration
  const { startTime, endTime, bookingType } = useMemo(() => {
    if (useInstantNow && selectedDate === todayStr) {
      const start = new Date();
      const end = new Date(start.getTime() + durationHours * 3600_000);
      return { startTime: start, endTime: end, bookingType: 'instant' as const };
    }
    const chosenSlot = timeslots.find((t) => t.hour === selectedTimeslotHour);
    if (chosenSlot) {
      return {
        startTime: new Date(chosenSlot.startTime),
        endTime: new Date(chosenSlot.endTime),
        bookingType: 'advance' as const,
      };
    }
    const fallbackStart = new Date(Date.now() + 3600_000);
    return {
      startTime: fallbackStart,
      endTime: new Date(fallbackStart.getTime() + durationHours * 3600_000),
      bookingType: 'advance' as const,
    };
  }, [useInstantNow, selectedDate, todayStr, durationHours, timeslots, selectedTimeslotHour]);

  // 4. Load live slot-by-slot PostgreSQL availability & authoritative facility rate for the chosen window
  const loadSlotAvailability = useCallback(async () => {
    if (!activeLocation) return;
    const reqId = ++availabilityReqIdRef.current;
    setLoadingSlots(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams({
        startTime: startTime.toISOString(),
        endTime: endTime.toISOString(),
      });
      if (selectedVehicle?.vehicleType) {
        params.set('vehicleType', selectedVehicle.vehicleType);
      }
      const data = await apiRequest<{
        slots: EvaluatedSlot[];
        hourlyRateCents: number;
        currency: string;
      }>(`/api/locations/${activeLocation.id}/availability?${params.toString()}`, { auth: false });
      if (reqId !== availabilityReqIdRef.current) return;

      setSlots(data.slots);
      if (typeof data.hourlyRateCents === 'number') {
        setLivePricing({
          hourlyRateCents: data.hourlyRateCents,
          currency: data.currency || activeLocation.currency,
        });
      }

      const distinctFloors = Array.from(new Set(data.slots.map((s) => s.floor)));
      setActiveFloor((prev) => (prev && distinctFloors.includes(prev) ? prev : distinctFloors[0] || ''));

      setSelectedSlotId((prev) => {
        if (prev && data.slots.some((s) => s.id === prev && s.bookable)) return prev;
        const firstOpen = data.slots.find((s) => s.bookable);
        return firstOpen ? firstOpen.id : null;
      });
    } catch (err) {
      if (reqId !== availabilityReqIdRef.current) return;
      setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch slot availability.');
      setSlots([]);
    } finally {
      if (reqId === availabilityReqIdRef.current) {
        setLoadingSlots(false);
      }
    }
  }, [activeLocation, startTime, endTime, selectedVehicle?.vehicleType]);

  useEffect(() => {
    void loadSlotAvailability();
  }, [loadSlotAvailability, refreshTrigger]);

  // Derived floor tabs & active floor bay rows
  const floors = useMemo(() => {
    const map = new Map<string, { total: number; open: number }>();
    for (const s of slots) {
      const entry = map.get(s.floor) || { total: 0, open: 0 };
      entry.total += 1;
      if (s.bookable) entry.open += 1;
      map.set(s.floor, entry);
    }
    return Array.from(map.entries()).map(([name, counts]) => ({
      name,
      ...counts,
    }));
  }, [slots]);

  const floorSlots = useMemo(
    () => (activeFloor ? slots.filter((s) => s.floor === activeFloor) : slots),
    [slots, activeFloor]
  );

  const { topRowSlots, bottomRowSlots } = useMemo(() => {
    const mid = Math.ceil(floorSlots.length / 2);
    return {
      topRowSlots: floorSlots.slice(0, mid),
      bottomRowSlots: floorSlots.slice(mid),
    };
  }, [floorSlots]);

  const selectedSlot = useMemo(
    () => slots.find((s) => s.id === selectedSlotId) || null,
    [slots, selectedSlotId]
  );

  // Switch active floor automatically if selected slot is on another floor
  const handleSelectFloor = (floorName: string) => {
    setActiveFloor(floorName);
    const inFloor = slots.filter((s) => s.floor === floorName);
    if (!inFloor.some((s) => s.id === selectedSlotId && s.bookable)) {
      const firstOpen = inFloor.find((s) => s.bookable);
      setSelectedSlotId(firstOpen ? firstOpen.id : null);
    }
  };

  const authoritativeRateCents = livePricing?.hourlyRateCents ?? activeLocation?.hourlyRateCents ?? 0;
  const authoritativeCurrency = livePricing?.currency ?? activeLocation?.currency ?? 'INR';

  // Authoritative estimated total calculated with the exact backend pricing formula (30-min increments)
  const estimatedCents = useMemo(() => {
    if (!activeLocation) return 0;
    const mins = Math.max(30, Math.ceil((endTime.getTime() - startTime.getTime()) / 60_000));
    const halfHours = Math.ceil(mins / 30);
    return Math.round((halfHours * authoritativeRateCents) / 2);
  }, [activeLocation, startTime, endTime, authoritativeRateCents]);

  const hasValidTimeWindow = useInstantNow
    ? selectedDate === todayStr
    : selectedTimeslotHour !== null &&
      timeslots.some((t) => t.hour === selectedTimeslotHour && t.status === 'available');

  const handleQuickAddVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingVehicle(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ vehicle: Vehicle }>('/api/vehicles', {
        method: 'POST',
        body: {
          plateNumber: newPlate,
          vehicleType: newType,
          make: newMake,
          model: newModel,
          color: newColor,
          isDefault: vehicles.length === 0,
        },
      });
      setVehicles((prev) => [res.vehicle, ...prev]);
      setSelectedVehicleId(res.vehicle.id);
      setShowAddVehicle(false);
      setNewPlate('');
      setNewMake('');
      setNewModel('');
      notify(`Vehicle ${res.vehicle.plateNumber} saved.`, 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save vehicle.');
    } finally {
      setSavingVehicle(false);
    }
  };

  const handleStartBooking = async () => {
    if (bookingInFlightRef.current) return;
    if (!profile) {
      onRequestAuth();
      return;
    }
    if (!activeLocation || !selectedSlot || !selectedSlot.bookable || !selectedVehicle) {
      setErrorMsg('Please select a registered vehicle and an eligible available parking slot.');
      return;
    }
    if (!hasValidTimeWindow) {
      setErrorMsg('Please choose an available date and timeslot before booking.');
      return;
    }

    // Fresh timestamp for instant bookings so sitting on the page never submits a stale past time
    const effectiveStart =
      useInstantNow && selectedDate === todayStr ? new Date() : startTime;
    const effectiveEnd =
      useInstantNow && selectedDate === todayStr
        ? new Date(effectiveStart.getTime() + durationHours * 3600_000)
        : endTime;

    const snapshot: CheckoutSnapshot = {
      locationName: activeLocation.name,
      locationCode: activeLocation.code,
      locationLat: activeLocation.latitude,
      locationLng: activeLocation.longitude,
      slotCode: selectedSlot.slotCode,
      floor: selectedSlot.floor,
      zoneName: selectedSlot.zoneName,
      plateNumber: selectedVehicle.plateNumber,
      vehicleLabel: `${selectedVehicle.make} ${selectedVehicle.model}`,
    };

    bookingInFlightRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);
    setCheckoutError(null);
    try {
      const res = await apiRequest<{
        booking: BookingRecord;
        paymentOrder: RazorpayOrderPublicData;
      }>('/api/bookings', {
        method: 'POST',
        body: {
          locationId: activeLocation.id,
          slotId: selectedSlot.id,
          vehicleId: selectedVehicle.id,
          bookingType,
          startTime: effectiveStart.toISOString(),
          endTime: effectiveEnd.toISOString(),
        },
      });
      setCheckoutSnapshot(snapshot);
      setPendingBooking(res.booking);
      setPaymentOrder(res.paymentOrder);
      setSignedQrPass(null);
      setQrPassError(null);
      setCheckoutStep('payment');
      // Immediately reflect the new pending_payment lock from PostgreSQL across the UI
      void loadSlotAvailability();
      void loadTimeslots();
      onBookingCompleted();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to lock slot reservation.');
      void loadSlotAvailability();
      void loadTimeslots();
    } finally {
      bookingInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const fetchSignedEntryQrPass = useCallback(async (bookingId: number) => {
    setLoadingQrPass(true);
    setQrPassError(null);
    try {
      const qr = await apiRequest<{
        token: string;
        issuedAt: string;
        expiresAt: string;
      }>(`/api/bookings/${bookingId}/qr-pass?purpose=entry`);
      setSignedQrPass(qr);
    } catch (err) {
      setSignedQrPass(null);
      setQrPassError(
        err instanceof Error ? err.message : 'Server-signed QR pass is currently unavailable.'
      );
    } finally {
      setLoadingQrPass(false);
    }
  }, []);

  const handleConfirmPayment = async () => {
    if (!paymentOrder || !checkoutSnapshot || paymentInFlightRef.current) return;
    if (!paymentOrder.gatewayConfigured) {
      setCheckoutError(
        'Online payment is temporarily unavailable. Your slot is still held — please try again shortly or contact support.'
      );
      return;
    }

    paymentInFlightRef.current = true;
    setSubmitting(true);
    setCheckoutError(null);
    try {
      let orderId = paymentOrder.razorpayOrderId;
      let keyId = paymentOrder.razorpayKeyId;

      if (!orderId || !keyId) {
        const orderRes = await apiRequest<{
          order: { razorpayOrderId: string; razorpayKeyId: string };
        }>('/api/payments/razorpay/order', {
          method: 'POST',
          body: { bookingId: paymentOrder.bookingId },
        });
        orderId = orderRes.order.razorpayOrderId;
        keyId = orderRes.order.razorpayKeyId;
      }

      const rzpResponse = await openRazorpayTestCheckout({
        keyId,
        orderId,
        amountSubunits: paymentOrder.amountCents,
        currency: paymentOrder.currency,
        bookingRef: paymentOrder.bookingRef,
        facilityName: checkoutSnapshot.locationName,
        customerEmail: profile?.email,
        customerName: profile?.fullName,
        customerPhone: profile?.phone ?? undefined,
      });

      const res = await apiRequest<{ booking: BookingRecord }>('/api/payments/razorpay/verify', {
        method: 'POST',
        body: {
          bookingId: paymentOrder.bookingId,
          razorpayOrderId: rzpResponse.razorpay_order_id,
          razorpayPaymentId: rzpResponse.razorpay_payment_id,
          razorpaySignature: rzpResponse.razorpay_signature,
        },
      });
      setPendingBooking(res.booking);
      setCheckoutStep('confirmed');
      void fetchSignedEntryQrPass(res.booking.id);
      notify('Payment verified — your reservation is confirmed.', 'success');
      onBookingCompleted();
      void loadSlotAvailability();
      void loadTimeslots();
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Payment verification failed.');
    } finally {
      paymentInFlightRef.current = false;
      setSubmitting(false);
    }
  };

  const handleCancelPendingHold = async () => {
    if (!pendingBooking || cancelInFlightRef.current) return;
    cancelInFlightRef.current = true;
    setCancellingHold(true);
    setCheckoutError(null);
    try {
      await apiRequest(`/api/bookings/${pendingBooking.id}/cancel`, {
        method: 'POST',
        body: { reason: 'Cancelled before completing payment' },
      });
      notify('Pending reservation cancelled and parking slot released.', 'info');
      setCheckoutStep('idle');
      setPendingBooking(null);
      setPaymentOrder(null);
      setSignedQrPass(null);
      setCheckoutSnapshot(null);
      onBookingCompleted();
      void loadSlotAvailability();
      void loadTimeslots();
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'Unable to release reservation hold.');
    } finally {
      cancelInFlightRef.current = false;
      setCancellingHold(false);
    }
  };

  useEffect(() => {
    if (checkoutStep === 'idle') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting && !cancellingHold) {
        setCheckoutStep('idle');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [checkoutStep, submitting, cancellingHold]);

  const renderSlotBayCard = (slot: EvaluatedSlot) => {
    const isSelected = selectedSlotId === slot.id;
    const status = getSlotVisualStatus(slot, isSelected);
    const VehicleIcon = slot.vehicleType === 'motorcycle' ? Bike : Car;

    const bayStyles = {
      selected:
        'bg-[#1CD4C6]/15 border-2 border-[#1CD4C6] text-[#1CD4C6] slotix-glow-ring cursor-pointer',
      available:
        'bg-[#111A1E] border border-[#222A2E] hover:border-[#1CD4C6]/75 hover:bg-[#162228] text-[#F2F6F8] cursor-pointer',
      reserved:
        'bg-amber-500/8 border border-amber-400/40 text-amber-300 cursor-not-allowed opacity-90',
      occupied:
        'bg-rose-500/8 border border-rose-500/30 text-rose-300/75 cursor-not-allowed opacity-75',
      maintenance:
        'bg-[#131517] border border-[#26292C] text-[#8B9BA3]/55 cursor-not-allowed opacity-65',
    }[status];

    return (
      <motion.button
        key={slot.id}
        type="button"
        disabled={!slot.bookable}
        onClick={() => setSelectedSlotId(slot.id)}
        whileHover={slot.bookable ? { y: -2 } : undefined}
        whileTap={slot.bookable ? { scale: 0.97 } : undefined}
        transition={{ duration: 0.16, ease: 'easeOut' }}
        title={slot.unavailableReason || `${slot.slotCode} · ${slot.zoneName} (${slot.vehicleType})`}
        className={`relative rounded-xl p-3 flex flex-col items-center justify-between gap-2 min-h-[92px] slotix-transition ${bayStyles}`}
      >
        {/* Top indicator row */}
        <div className="w-full flex items-center justify-between text-[10px] font-mono">
          <span className="font-bold tracking-tight">{slot.slotCode}</span>
          {status === 'selected' && <CheckCircle2 className="w-3.5 h-3.5 text-[#1CD4C6]" />}
          {status === 'reserved' && <Lock className="w-3 h-3 text-amber-400" />}
          {status === 'maintenance' && <Wrench className="w-3 h-3 text-[#8B9BA3]" />}
          {status === 'available' && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#1CD4C6]" aria-hidden="true" />
          )}
        </div>

        {/* Center Vehicle / Status Visual */}
        <div className="flex items-center justify-center my-0.5">
          {status === 'maintenance' ? (
            <Wrench className="w-5 h-5 text-[#8B9BA3]/60" />
          ) : status === 'reserved' ? (
            <Lock className="w-5 h-5 text-amber-400/90" />
          ) : (
            <VehicleIcon
              className={`w-6 h-6 ${
                status === 'selected'
                  ? 'text-[#1CD4C6]'
                  : status === 'occupied'
                    ? 'text-rose-400/70'
                    : 'text-[#8B9BA3]/75'
              }`}
            />
          )}
        </div>

        {/* Bottom label */}
        <div className="text-[10px] font-medium capitalize truncate max-w-full">
          {status === 'selected'
            ? 'Selected'
            : status === 'available'
              ? slot.vehicleType
              : status}
        </div>
      </motion.button>
    );
  };

  if (loadingLocations && locations.length === 0) {
    return (
      <div className="flex-1 bg-transparent slotix-page-in p-3.5 sm:p-4 lg:p-6 overflow-y-auto" aria-busy="true" aria-label="Loading parking booking dashboard">
        <div className="max-w-[1440px] mx-auto grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
          <div className="xl:col-span-7 rounded-2xl bg-[#111A1E] border border-[#222A2E] p-4 sm:p-5 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-[#222A2E]">
              <div className="space-y-2 flex-1 min-w-[200px]">
                <SkeletonBlock className="h-3.5 w-36" />
                <SkeletonBlock className="h-6 w-56" />
                <SkeletonBlock className="h-3.5 w-72 max-w-full" />
              </div>
              <SkeletonBlock className="h-10 w-full sm:w-52 rounded-xl" />
            </div>
            <div className="flex items-center gap-2">
              <SkeletonBlock className="h-10 w-24 rounded-xl" />
              <SkeletonBlock className="h-10 w-24 rounded-xl" />
              <SkeletonBlock className="h-10 w-24 rounded-xl" />
            </div>
            <div className="rounded-2xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                {Array.from({ length: 5 }).map((_, i) => (
                  <SkeletonBlock key={`top-${i}`} className="h-[92px] rounded-xl" />
                ))}
              </div>
              <SkeletonBlock className="h-8 w-full rounded-lg" />
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                {Array.from({ length: 5 }).map((_, i) => (
                  <SkeletonBlock key={`bot-${i}`} className="h-[92px] rounded-xl" />
                ))}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <SkeletonBlock key={`ts-${i}`} className="h-10 w-20 rounded-xl" />
              ))}
            </div>
            <div className="pt-4 border-t border-[#222A2E] flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-2">
                <SkeletonBlock className="h-3.5 w-44" />
                <SkeletonBlock className="h-7 w-28" />
              </div>
              <SkeletonBlock className="h-12 w-full sm:w-44 rounded-xl" />
            </div>
          </div>
          <div className="xl:col-span-5 rounded-2xl bg-[#111A1E] border border-[#222A2E] p-5 min-h-[420px] flex flex-col justify-between gap-4">
            <div className="flex items-center justify-between">
              <SkeletonBlock className="h-5 w-44" />
              <SkeletonBlock className="h-4 w-24" />
            </div>
            <SkeletonBlock className="flex-1 min-h-[260px] rounded-xl" />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <SkeletonBlock className="h-14 rounded-xl" />
              <SkeletonBlock className="h-14 rounded-xl" />
              <SkeletonBlock className="h-14 rounded-xl" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (!activeLocation) {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-[#0B1215]">
        <div className="max-w-md rounded-2xl bg-[#111A1E] border border-[#222A2E] p-6 text-center space-y-3">
          <Building2 className="w-8 h-8 text-[#1CD4C6] mx-auto" />
          <h2 className="text-base font-bold text-[#F2F6F8]">No Active Facilities Available</h2>
          <p className="text-xs text-[#8B9BA3]">
            No active parking facilities were returned from the database. Return to Discover Map or
            check Admin Infrastructure.
          </p>
          <ActionButton variant="primary" onClick={onBackToMap}>
            Return to Map
          </ActionButton>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 bg-transparent slotix-page-in p-3.5 sm:p-4 lg:p-6 overflow-y-auto">
      <div className="max-w-[1440px] mx-auto grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* SECTION B — PARKING BOOKING PANEL (7 cols on xl) */}
        <section className="xl:col-span-7 rounded-2xl bg-[#111A1E] border border-[#222A2E] flex flex-col overflow-hidden shadow-[0_18px_48px_-24px_rgba(0,0,0,0.85)]">
          {/* 1. Facility Header & Selector */}
          <div className="p-4 sm:p-5 border-b border-[#222A2E] flex flex-col sm:flex-row sm:flex-wrap sm:items-start justify-between gap-3.5 sm:gap-4">
            <div className="space-y-1 min-w-0 flex-1">
              <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-[#8B9BA3]">
                <button
                  type="button"
                  onClick={onBackToMap}
                  className="inline-flex items-center gap-1 text-[#1CD4C6] hover:text-[#15B8AB] font-medium cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Map
                </button>
                <span aria-hidden="true">/</span>
                <span className="font-mono text-[#F2F6F8]">{activeLocation.code}</span>
                <span aria-hidden="true">·</span>
                <span>{activeLocation.openingHours}</span>
                {activeLocation.isDemoData && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-amber-300">Seeded Demo Facility</span>
                  </>
                )}
              </div>
              <h2 className="text-lg sm:text-xl font-bold text-[#F2F6F8] truncate">{activeLocation.name}</h2>
              <p className="text-xs text-[#8B9BA3] truncate">{activeLocation.address}</p>
            </div>

            <div className="flex items-center gap-2 shrink-0 w-full sm:w-auto">
              <select
                aria-label="Select parking facility"
                value={activeLocation.id}
                onChange={(e) => {
                  setSelectedLocationId(Number(e.target.value));
                  setSelectedSlotId(null);
                }}
                className="flex-1 sm:flex-none w-full sm:w-auto sm:max-w-[240px] min-h-[40px] rounded-xl bg-[#162228] border border-[#32383B] px-3 py-2 text-xs font-medium text-[#F2F6F8] cursor-pointer"
              >
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                    {loc.isDemoData ? ' [Demo]' : ''} ({formatCurrency(loc.hourlyRateCents, loc.currency)}/h)
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  void loadSlotAvailability();
                  void loadTimeslots();
                }}
                title="Refresh live slot availability"
                aria-label="Refresh live slot availability"
                className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl bg-[#162228] hover:bg-[#1C2A31] border border-[#32383B] text-[#8B9BA3] hover:text-[#1CD4C6] slotix-transition slotix-press cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${loadingSlots ? 'animate-spin text-[#1CD4C6]' : ''}`} />
              </button>
            </div>
          </div>

          <div className="p-4 sm:p-5 space-y-5 sm:space-y-6 flex-1">
            {errorMsg && (
              <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* 2. Parking Floor Selector + Status Legend */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5 flex-wrap">
                {floors.map((floor) => {
                  const active = activeFloor === floor.name;
                  return (
                    <button
                      key={floor.name}
                      type="button"
                      onClick={() => handleSelectFloor(floor.name)}
                      className={`px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-semibold slotix-transition slotix-press cursor-pointer whitespace-nowrap border ${
                        active
                          ? 'bg-[#1CD4C6] text-[#0B1215] border-[#1CD4C6]'
                          : 'bg-[#162228] text-[#F2F6F8] border-[#32383B] hover:border-[#1CD4C6]/50'
                      }`}
                    >
                      <span>{floor.name}</span>
                      <span
                        className={`ml-2 font-mono text-[11px] tabular-nums ${
                          active ? 'text-[#0B1215]/80' : 'text-[#8B9BA3]'
                        }`}
                      >
                        {floor.open}/{floor.total}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Clean Unboxed Status Indicators */}
              <div className="flex items-center flex-wrap gap-x-3.5 gap-y-1 text-[11px] text-[#8B9BA3]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#1CD4C6]" />
                  Available
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-400" />
                  Reserved
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-rose-400" />
                  Occupied
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#6D7477]" />
                  Maintenance
                </span>
              </div>
            </div>

            {/* 3. Architectural Parking Floor Layout */}
            <div className="rounded-2xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-3">
              {selectedVehicle && (
                <div className="flex items-center justify-between text-[11px] text-[#8B9BA3] pb-1 border-b border-[#23272B]">
                  <span>
                    Showing <span className="text-[#F2F6F8] font-medium capitalize">{selectedVehicle.vehicleType}</span> bays compatible with{' '}
                    <span className="font-mono text-[#1CD4C6]">{selectedVehicle.plateNumber}</span>
                  </span>
                  <span className="font-mono tabular-nums">
                    {floorSlots.filter((s) => s.bookable).length} bookable
                  </span>
                </div>
              )}
              {loadingSlots ? (
                <div className="space-y-3" aria-busy="true" aria-label="Syncing floor bays">
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <SkeletonBlock key={`slot-top-${i}`} className="h-[92px] rounded-xl" />
                    ))}
                  </div>
                  <SkeletonBlock className="h-8 w-full rounded-lg" />
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <SkeletonBlock key={`slot-bot-${i}`} className="h-[92px] rounded-xl" />
                    ))}
                  </div>
                </div>
              ) : floorSlots.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#8B9BA3]">
                  No compatible slots found on this floor for the selected vehicle or time window.
                </div>
              ) : (
                <>
                  {/* Upper Row of Parking Bays */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                    {topRowSlots.map(renderSlotBayCard)}
                  </div>

                  {/* Center Driving Aisle Divider */}
                  <div className="py-2 px-4 rounded-lg bg-[#111A1E] border border-dashed border-[#2F3439] flex items-center justify-between text-[10px] font-mono text-[#8B9BA3] tracking-wider">
                    <span className="text-[#1CD4C6] flex items-center gap-1.5">
                      <span>ENTRY</span>
                      <ArrowRight className="w-3 h-3" />
                    </span>
                    <span className="hidden sm:inline">
                      {activeFloor.toUpperCase()} · DRIVING LANE
                    </span>
                    <span className="flex items-center gap-1.5">
                      <span>EXIT</span>
                      <ArrowRight className="w-3 h-3" />
                    </span>
                  </div>

                  {/* Lower Row of Parking Bays */}
                  {bottomRowSlots.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-2.5">
                      {bottomRowSlots.map(renderSlotBayCard)}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* 4. Date, Duration & Available Timeslot Selector */}
            <div className="space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#F2F6F8]">
                  <Calendar className="w-4 h-4 text-[#1CD4C6]" />
                  <span>Date &amp; Timeslot</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDate(todayStr);
                      setUseInstantNow(true);
                    }}
                    className={`px-3 py-1.5 min-h-[38px] rounded-lg text-xs font-semibold slotix-transition slotix-press cursor-pointer ${
                      selectedDate === todayStr
                        ? 'bg-[#162228] text-[#1CD4C6] border border-[#1CD4C6]/40'
                        : 'text-[#8B9BA3] hover:text-[#F2F6F8]'
                    }`}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedDate(tomorrowStr);
                      setUseInstantNow(false);
                    }}
                    className={`px-3 py-1.5 min-h-[38px] rounded-lg text-xs font-semibold slotix-transition slotix-press cursor-pointer ${
                      selectedDate === tomorrowStr
                        ? 'bg-[#162228] text-[#1CD4C6] border border-[#1CD4C6]/40'
                        : 'text-[#8B9BA3] hover:text-[#F2F6F8]'
                    }`}
                  >
                    Tomorrow
                  </button>
                  <input
                    type="date"
                    aria-label="Booking date"
                    min={todayStr}
                    value={selectedDate}
                    onChange={(e) => {
                      const nextDate = e.target.value || todayStr;
                      setSelectedDate(nextDate);
                      setUseInstantNow(nextDate === todayStr);
                    }}
                    className="min-h-[38px] rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-1.5 text-xs font-mono text-[#F2F6F8] cursor-pointer"
                  />
                </div>
              </div>

              {/* Duration Pills (Interactive Segmented Selector) */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[#8B9BA3] flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#15B8AB]" />
                  Duration
                </span>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {DURATION_CHOICES.map((hrs) => (
                    <button
                      key={hrs}
                      type="button"
                      onClick={() => setDurationHours(hrs)}
                      className={`px-3 py-1.5 min-h-[38px] rounded-lg text-xs font-mono font-semibold slotix-transition slotix-press cursor-pointer border ${
                        durationHours === hrs
                          ? 'bg-[#1CD4C6] text-[#0B1215] border-[#1CD4C6]'
                          : 'bg-[#162228] text-[#F2F6F8] border-[#32383B] hover:border-[#1CD4C6]/50'
                      }`}
                    >
                      {hrs}h
                    </button>
                  ))}
                </div>
              </div>

              {/* Rounded Interactive Timeslot Buttons (backed by /api/locations/:id/timeslots) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11px] text-[#8B9BA3]">
                  <span>Available Entry Timeslots</span>
                  {loadingTimeslots && <span className="text-[#1CD4C6]">Checking schedule...</span>}
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedDate === todayStr && (
                    <button
                      type="button"
                      onClick={() => {
                        setUseInstantNow(true);
                        setSelectedTimeslotHour(null);
                      }}
                      className={`px-3.5 py-2 min-h-[40px] rounded-xl text-xs font-semibold slotix-transition slotix-press cursor-pointer border whitespace-nowrap ${
                        useInstantNow
                          ? 'bg-[#1CD4C6] text-[#0B1215] border-[#1CD4C6] shadow-[0_6px_18px_-8px_rgba(28,212,198,0.6)]'
                          : 'bg-[#162228] text-[#F2F6F8] border-[#32383B] hover:border-[#1CD4C6]/60'
                      }`}
                    >
                      Now (Instant)
                    </button>
                  )}

                  {timeslots.map((slot) => {
                    const isSelected = !useInstantNow && selectedTimeslotHour === slot.hour;
                    const disabled = slot.status !== 'available';
                    return (
                      <button
                        key={slot.hour}
                        type="button"
                        disabled={disabled}
                        title={
                          slot.status === 'past'
                            ? 'Time window already passed'
                            : slot.status === 'full'
                              ? 'Fully booked for this window'
                              : `${slot.availableSlots} slots open`
                        }
                        onClick={() => {
                          setUseInstantNow(false);
                          setSelectedTimeslotHour(slot.hour);
                        }}
                        className={`px-3 py-2 min-h-[40px] rounded-xl text-xs font-mono font-semibold slotix-transition border whitespace-nowrap ${
                          isSelected
                            ? 'bg-[#1CD4C6] text-[#0B1215] border-[#1CD4C6] shadow-[0_6px_18px_-8px_rgba(28,212,198,0.6)] slotix-press cursor-pointer'
                            : disabled
                              ? 'bg-[#111A1E] text-[#8B9BA3]/40 border-[#26292C] line-through cursor-not-allowed'
                              : 'bg-[#162228] text-[#F2F6F8] border-[#32383B] hover:border-[#1CD4C6]/60 slotix-press cursor-pointer'
                        }`}
                      >
                        {slot.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* 5. Compact Vehicle Selector (Real /api/vehicles) */}
            <div className="pt-4 border-t border-[#222A2E] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#F2F6F8] flex items-center gap-1.5">
                  <Car className="w-3.5 h-3.5 text-[#1CD4C6]" />
                  Vehicle
                </span>
                {profile && (
                  <button
                    type="button"
                    onClick={() => setShowAddVehicle((v) => !v)}
                    className="text-xs text-[#1CD4C6] hover:text-[#15B8AB] flex items-center gap-1 font-medium cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {showAddVehicle ? 'Use Saved' : 'Register Vehicle'}
                  </button>
                )}
              </div>

              {!profile ? (
                <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <span className="text-[#8B9BA3]">
                    Sign in to select your vehicle and confirm a live reservation.
                  </span>
                  <button
                    type="button"
                    onClick={onRequestAuth}
                    className="text-[#1CD4C6] hover:text-[#15B8AB] font-semibold cursor-pointer"
                  >
                    Sign In →
                  </button>
                </div>
              ) : showAddVehicle ? (
                <form
                  onSubmit={handleQuickAddVehicle}
                  className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-3.5 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs"
                >
                  <input
                    required
                    placeholder="Plate (e.g. 8SLX429)"
                    value={newPlate}
                    onChange={(e) => setNewPlate(e.target.value)}
                    className="min-h-[40px] rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8] uppercase font-mono"
                  />
                  <select
                    value={newType}
                    onChange={(e) => setNewType(e.target.value as 'car' | 'suv' | 'motorcycle')}
                    className="min-h-[40px] rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  >
                    <option value="car">Car / Sedan</option>
                    <option value="suv">SUV</option>
                    <option value="motorcycle">Motorcycle</option>
                  </select>
                  <input
                    required
                    placeholder="Make"
                    value={newMake}
                    onChange={(e) => setNewMake(e.target.value)}
                    className="min-h-[40px] rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  />
                  <input
                    required
                    placeholder="Model"
                    value={newModel}
                    onChange={(e) => setNewModel(e.target.value)}
                    className="min-h-[40px] rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  />
                  <input
                    required
                    placeholder="Color"
                    value={newColor}
                    onChange={(e) => setNewColor(e.target.value)}
                    className="min-h-[40px] rounded-lg bg-[#162228] border border-[#32383B] px-2.5 py-2 text-[#F2F6F8]"
                  />
                  <button
                    type="submit"
                    disabled={savingVehicle}
                    className="min-h-[40px] rounded-lg bg-[#1CD4C6] hover:bg-[#15B8AB] text-[#0B1215] font-bold px-3 py-2 cursor-pointer slotix-press disabled:opacity-50"
                  >
                    {savingVehicle ? 'Saving...' : 'Save'}
                  </button>
                </form>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {vehicles.map((v) => {
                    const active = selectedVehicleId === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setSelectedVehicleId(v.id)}
                        className={`min-h-[40px] rounded-xl border px-3.5 py-2 text-left text-xs slotix-transition slotix-press cursor-pointer ${
                          active
                            ? 'bg-[#1CD4C6]/12 border-[#1CD4C6] text-[#F2F6F8]'
                            : 'bg-[#111A1E] border-[#222A2E] text-[#8B9BA3] hover:text-[#F2F6F8] hover:border-[#3A3F44]'
                        }`}
                      >
                        <span className="font-mono font-bold text-[#F2F6F8]">{v.plateNumber}</span>
                        <span className="mx-1.5 text-[#8B9BA3]">·</span>
                        <span>
                          {v.make} {v.model}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 6. Price & Prominent Book Parking Footer */}
          <div className="px-4 sm:px-5 py-4 border-t border-[#222A2E] bg-[#111A1E] flex flex-col sm:flex-row sm:flex-wrap sm:items-center justify-between gap-3.5 sm:gap-4">
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs text-[#8B9BA3] tabular-nums">
                {durationHours} {durationHours === 1 ? 'hour' : 'hours'} ·{' '}
                {selectedSlot ? `Slot ${selectedSlot.slotCode} (${selectedSlot.floor})` : 'Select a slot'}{' '}
                · {formatCurrency(authoritativeRateCents, authoritativeCurrency)}/hr
              </div>
              <div className="flex items-baseline flex-wrap gap-x-2.5 gap-y-0.5">
                <span className="font-mono text-2xl font-bold text-[#F2F6F8] tabular-nums">
                  {formatCurrency(estimatedCents, authoritativeCurrency)}
                </span>
                <span className="text-[11px] text-[#8B9BA3] tabular-nums">
                  {selectedDate} ·{' '}
                  {useInstantNow && selectedDate === todayStr
                    ? 'Starts now'
                    : selectedTimeslotHour !== null
                      ? `${String(selectedTimeslotHour).padStart(2, '0')}:00`
                      : 'Select timeslot'}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={
                submitting ||
                loadingSlots ||
                (Boolean(profile) && (!selectedSlot?.bookable || !selectedVehicleId || !hasValidTimeWindow))
              }
              onClick={() => void handleStartBooking()}
              className="w-full sm:w-auto min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#1CD4C6] hover:bg-[#15B8AB] disabled:bg-[#162228] disabled:text-[#8B9BA3] px-7 py-3 text-sm font-extrabold text-[#0B1215] slotix-transition slotix-press cursor-pointer disabled:cursor-not-allowed shadow-[0_10px_28px_-8px_rgba(28,212,198,0.55)] whitespace-nowrap"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              {submitting
                ? 'Locking Slot...'
                : !profile
                  ? 'Sign In to Book Parking'
                  : 'Book Parking'}
            </button>
          </div>
        </section>

        {/* SECTION C — RIGHT IMMERSIVE VISUAL PANEL (5 cols on xl) */}
        <section className="xl:col-span-5 flex flex-col min-h-[420px] sm:min-h-[480px]">
          <ParkingFloorVisualPanel
            location={activeLocation}
            activeFloor={activeFloor || 'Level 1'}
            floorSlots={floorSlots}
            selectedSlot={selectedSlot}
            onSelectSlot={(slotId) => setSelectedSlotId(slotId)}
          />
        </section>
      </div>

      {/* Verified Checkout & QR Entry Pass Overlay */}
      <AnimatePresence>
        {checkoutStep !== 'idle' && pendingBooking && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            onClick={(e) => {
              if (e.target === e.currentTarget && !submitting && !cancellingHold) {
                setCheckoutStep('idle');
              }
            }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B1215]/80 backdrop-blur-sm p-3.5 sm:p-4"
            role="dialog"
            aria-modal="true"
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 12 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="w-full max-w-lg max-h-[90dvh] overflow-y-auto rounded-2xl bg-[#111A1E] border border-[#222A2E] shadow-2xl"
            >
              <div className="px-5 sm:px-6 py-4 border-b border-[#222A2E] flex items-center justify-between sticky top-0 bg-[#111A1E] z-10">
                <div className="flex items-center gap-2 text-sm font-bold text-[#F2F6F8]">
                  <ShieldCheck className="w-4 h-4 text-[#1CD4C6]" />
                  {checkoutStep === 'payment'
                    ? 'Verify & Complete Payment'
                    : 'Reservation Confirmed'}
                </div>
                <button
                  type="button"
                  onClick={() => setCheckoutStep('idle')}
                  className="p-2 rounded-lg text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] cursor-pointer"
                  aria-label="Close checkout dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {checkoutStep === 'payment' && paymentOrder && checkoutSnapshot && (
                <div className="p-5 sm:p-6 space-y-5">
                  {checkoutError && (
                    <div className="rounded-xl bg-rose-500/10 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5">
                      <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                      <span>{checkoutError}</span>
                    </div>
                  )}

                  <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-2.5 text-xs">
                    <div className="flex justify-between gap-3">
                      <span className="text-[#8B9BA3] shrink-0">Booking Ref</span>
                      <span className="font-mono font-bold text-[#1CD4C6] text-right truncate">
                        {pendingBooking.bookingRef}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#8B9BA3] shrink-0">Facility &amp; Slot</span>
                      <span className="font-mono text-[#F2F6F8] text-right truncate">
                        {checkoutSnapshot.locationName} · {checkoutSnapshot.slotCode} ({checkoutSnapshot.floor})
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#8B9BA3] shrink-0">Vehicle</span>
                      <span className="font-mono text-[#F2F6F8] text-right truncate">
                        {checkoutSnapshot.plateNumber} · {checkoutSnapshot.vehicleLabel}
                      </span>
                    </div>
                    <div className="flex justify-between gap-3">
                      <span className="text-[#8B9BA3] shrink-0">Window</span>
                      <span className="text-[#F2F6F8] tabular-nums text-right">
                        {formatDateTime(pendingBooking.startTime)} →{' '}
                        {formatDateTime(pendingBooking.endTime)}
                      </span>
                    </div>
                    {paymentOrder.razorpayOrderId && (
                      <div className="flex justify-between gap-3">
                        <span className="text-[#8B9BA3] shrink-0">Razorpay Order</span>
                        <span className="font-mono text-[#F2F6F8] text-right truncate">
                          {paymentOrder.razorpayOrderId}
                        </span>
                      </div>
                    )}
                    <div className="pt-2.5 border-t border-[#222A2E] flex items-center justify-between gap-3">
                      <span className="text-sm font-semibold text-[#F2F6F8]">Authoritative Total</span>
                      <span className="font-mono text-xl font-bold text-[#1CD4C6] tabular-nums">
                        {formatCurrency(paymentOrder.amountCents, paymentOrder.currency)}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-semibold text-[#F2F6F8] flex items-center gap-1.5">
                        <CreditCard className="w-3.5 h-3.5 text-[#1CD4C6]" />
                        Secure payment
                      </div>
                      {paymentOrder.mode !== 'live' && (
                        <span className="rounded-full border border-[#1CD4C6]/25 bg-[#1CD4C6]/10 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-[#1CD4C6]">
                          Test mode
                        </span>
                      )}
                    </div>
                    {paymentOrder.gatewayConfigured ? (
                      <p className="text-[#8B9BA3] leading-relaxed">
                        You will complete this payment in Razorpay's secure window. Your reservation
                        is confirmed only after the payment is verified on our server.
                      </p>
                    ) : (
                      <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 p-3 text-amber-200 space-y-1">
                        <div className="font-semibold">Online payment is temporarily unavailable</div>
                        <p className="text-[11px] text-amber-200/85 leading-relaxed">
                          Your slot stays held. Please try again shortly or contact support and we
                          will help you complete this reservation.
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col-reverse sm:flex-row sm:flex-wrap items-stretch sm:items-center justify-between gap-2.5 pt-2">
                    <ActionButton
                      variant="danger"
                      disabled={submitting || cancellingHold}
                      onClick={() => void handleCancelPendingHold()}
                    >
                      {cancellingHold ? 'Releasing...' : 'Cancel Hold'}
                    </ActionButton>
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <ActionButton
                        variant="secondary"
                        disabled={submitting || cancellingHold}
                        onClick={() => setCheckoutStep('idle')}
                      >
                        Pay Later
                      </ActionButton>
                      <ActionButton
                        variant="primary"
                        disabled={submitting || cancellingHold || !paymentOrder.gatewayConfigured}
                        onClick={() => void handleConfirmPayment()}
                      >
                        {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        {submitting
                          ? 'Verifying with Razorpay...'
                          : `Pay ${formatCurrency(
                              paymentOrder.amountCents,
                              paymentOrder.currency
                            )} securely`}
                      </ActionButton>
                    </div>
                  </div>
                </div>
              )}

              {checkoutStep === 'confirmed' && checkoutSnapshot && (
                <div className="p-5 sm:p-6 text-center space-y-5">
                  <div className="inline-flex items-center gap-2 text-[#1CD4C6] font-semibold text-sm">
                    <CheckCircle2 className="w-5 h-5" />
                    Slot Reserved &amp; Payment Verified
                  </div>
                  <div className="rounded-lg bg-[#15B8AB]/10 border border-[#15B8AB]/30 p-2.5 text-xs text-[#B7C4C9] text-left leading-relaxed">
                    This QR is your <strong>server-signed gate entry pass</strong>, used to walk in at the
                    parking gate after the payment step. It is <strong>not a payment QR</strong>.
                    Payment for this reservation has already been completed.
                  </div>

                  {loadingQrPass ? (
                    <div className="py-8 flex flex-col items-center gap-2 text-xs text-[#8B9BA3]">
                      <Loader2 className="w-5 h-5 animate-spin text-[#1CD4C6]" />
                      Issuing server-signed gate entry pass
                      (this QR is for gate entry, not for payment)
                    </div>
                  ) : signedQrPass ? (
                    <div className="space-y-2">
                      <div className="inline-block bg-white p-4 rounded-2xl">
                        <QRCodeSVG value={signedQrPass.token} size={168} />
                      </div>
                      <div className="text-[11px] font-mono text-[#1CD4C6]">
                        Cryptographically Signed Gate Token · Expires{' '}
                        {formatDateTime(signedQrPass.expiresAt)}
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3.5 text-xs text-amber-200 text-left">
                      {qrPassError ||
                        'Server-signed QR pass requires QR_SIGNING_SECRET to be configured on the backend.'}
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="font-mono text-lg font-bold text-[#F2F6F8]">
                      {pendingBooking.bookingRef}
                    </div>
                    <p className="text-xs text-[#8B9BA3]">
                      Slot {checkoutSnapshot.slotCode} ({checkoutSnapshot.floor}) · {checkoutSnapshot.locationName}
                    </p>
                    <p className="text-[11px] font-mono text-[#8B9BA3]">
                      {checkoutSnapshot.plateNumber} · {formatDateTime(pendingBooking.startTime)} →{' '}
                      {formatDateTime(pendingBooking.endTime)}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center justify-center gap-3 pt-1">
                    <a
                      href={buildGoogleMapsNavigationUrl({
                        destinationLat: checkoutSnapshot.locationLat,
                        destinationLng: checkoutSnapshot.locationLng,
                      })}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#32383B] bg-[#162228] hover:border-[#1CD4C6] px-4 py-2.5 text-xs font-semibold text-[#1CD4C6] slotix-transition slotix-press"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Navigate in Google Maps
                    </a>
                    <ActionButton variant="primary" onClick={() => setCheckoutStep('idle')}>
                      Done
                    </ActionButton>
                  </div>
                </div>
              )}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
