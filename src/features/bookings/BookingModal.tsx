import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertCircle,
  Calendar,
  Car,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  Plus,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../components/Toast';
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

interface BookingModalProps {
  location: ParkingLocation;
  onClose: () => void;
  onCompleted: () => void;
  onRequestAuth?: () => void;
}

const DURATION_OPTIONS = [1, 2, 3, 4, 6, 12, 24] as const;

function toLocalDateTimeInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function BookingModal({
  location,
  onClose,
  onCompleted,
  onRequestAuth,
}: BookingModalProps) {
  const { profile, signInWithGoogle } = useAuth();
  const { notify } = useToast();

  const [step, setStep] = useState<'configure' | 'checkout' | 'confirmed'>('configure');
  const [bookingType, setBookingType] = useState<'instant' | 'advance'>('instant');
  const [advanceStartStr, setAdvanceStartStr] = useState(() =>
    toLocalDateTimeInput(new Date(Date.now() + 60 * 60 * 1000))
  );
  const [durationHours, setDurationHours] = useState<number>(2);

  // Vehicles
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState<number | null>(null);
  const [showAddVehicle, setShowAddVehicle] = useState(false);
  const [newPlate, setNewPlate] = useState('');
  const [newType, setNewType] = useState<'car' | 'suv' | 'motorcycle'>('car');
  const [newMake, setNewMake] = useState('');
  const [newModel, setNewModel] = useState('');
  const [newColor, setNewColor] = useState('Midnight Grey');
  const [savingVehicle, setSavingVehicle] = useState(false);

  // Slots availability
  const [slots, setSlots] = useState<EvaluatedSlot[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(true);
  const [selectedSlotId, setSelectedSlotId] = useState<number | null>(null);

  // Checkout & confirmation state
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingBooking, setPendingBooking] = useState<BookingRecord | null>(null);
  const [paymentOrder, setPaymentOrder] = useState<RazorpayOrderPublicData | null>(null);
  const [signedQrPass, setSignedQrPass] = useState<{
    token: string;
    expiresAt: string;
  } | null>(null);
  const [qrPassError, setQrPassError] = useState<string | null>(null);

  const { startTime, endTime } = useMemo(() => {
    const start =
      bookingType === 'instant'
        ? new Date()
        : new Date(advanceStartStr || Date.now() + 3600000);
    const validStart = Number.isNaN(start.getTime()) ? new Date() : start;
    const end = new Date(validStart.getTime() + durationHours * 60 * 60 * 1000);
    return { startTime: validStart, endTime: end };
  }, [bookingType, advanceStartStr, durationHours]);

  const estimatedCents = useMemo(() => {
    const mins = Math.max(30, Math.ceil((endTime.getTime() - startTime.getTime()) / 60000));
    const halfHours = Math.ceil(mins / 30);
    return Math.round((halfHours * location.hourlyRateCents) / 2);
  }, [startTime, endTime, location.hourlyRateCents]);

  const selectedVehicle = useMemo(
    () => vehicles.find((v) => v.id === selectedVehicleId) || null,
    [vehicles, selectedVehicleId]
  );

  // Group slots by zone & floor for fast visual scanning
  const groupedSlots = useMemo(() => {
    const map = new Map<string, EvaluatedSlot[]>();
    for (const slot of slots) {
      const key = `${slot.zoneName} · ${slot.floor}`;
      const list = map.get(key) || [];
      list.push(slot);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [slots]);

  // Load user's registered vehicles
  const loadVehicles = useCallback(async () => {
    if (!profile) return;
    try {
      const data = await apiRequest<{ vehicles: Vehicle[] }>('/api/vehicles');
      setVehicles(data.vehicles);
      if (data.vehicles.length > 0) {
        const def = data.vehicles.find((v) => v.isDefault) || data.vehicles[0];
        setSelectedVehicleId((prev) => prev ?? def.id);
      } else {
        setShowAddVehicle(true);
      }
    } catch (err) {
      console.error('Load vehicles error:', err);
    }
  }, [profile]);

  useEffect(() => {
    void loadVehicles();
  }, [loadVehicles]);

  // Load live slot availability from PostgreSQL for selected time window & vehicle type
  const loadAvailability = useCallback(async () => {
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
      const data = await apiRequest<{ slots: EvaluatedSlot[] }>(
        `/api/locations/${location.id}/availability?${params.toString()}`,
        { auth: false }
      );
      setSlots(data.slots);
      setSelectedSlotId((prev) => {
        if (prev && data.slots.some((s) => s.id === prev && s.bookable)) return prev;
        const firstOpen = data.slots.find((s) => s.bookable);
        return firstOpen ? firstOpen.id : null;
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to check slot availability.');
    } finally {
      setLoadingSlots(false);
    }
  }, [location.id, startTime, endTime, selectedVehicle?.vehicleType]);

  useEffect(() => {
    void loadAvailability();
  }, [loadAvailability]);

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
      notify(`Vehicle ${res.vehicle.plateNumber} registered.`, 'success');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to register vehicle.');
    } finally {
      setSavingVehicle(false);
    }
  };

  const [cancellingHold, setCancellingHold] = useState(false);

  const handleCreateReservation = async () => {
    if (!selectedVehicleId || !selectedSlotId) {
      setErrorMsg('Please select both a registered vehicle and an available parking slot.');
      return;
    }

    const effectiveStart = bookingType === 'instant' ? new Date() : startTime;
    const effectiveEnd =
      bookingType === 'instant'
        ? new Date(effectiveStart.getTime() + durationHours * 60 * 60 * 1000)
        : endTime;

    if (bookingType === 'advance' && effectiveStart.getTime() < Date.now() - 60_000) {
      setErrorMsg('Scheduled arrival time cannot be in the past.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        booking: BookingRecord;
        paymentOrder: RazorpayOrderPublicData;
      }>('/api/bookings', {
        method: 'POST',
        body: {
          locationId: location.id,
          slotId: selectedSlotId,
          vehicleId: selectedVehicleId,
          bookingType,
          startTime: effectiveStart.toISOString(),
          endTime: effectiveEnd.toISOString(),
        },
      });
      setPendingBooking(res.booking);
      setPaymentOrder(res.paymentOrder);
      setSignedQrPass(null);
      setQrPassError(null);
      setStep('checkout');
      void loadAvailability();
      onCompleted();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to lock slot reservation.');
      void loadAvailability();
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelPendingHold = async () => {
    if (!pendingBooking || cancellingHold) return;
    setCancellingHold(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/bookings/${pendingBooking.id}/cancel`, {
        method: 'POST',
        body: { reason: 'Cancelled before completing payment' },
      });
      notify('Pending reservation cancelled and slot released.', 'info');
      setPendingBooking(null);
      setPaymentOrder(null);
      setStep('configure');
      void loadAvailability();
      onCompleted();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to release pending hold.');
    } finally {
      setCancellingHold(false);
    }
  };

  const handleVerifyPayment = async () => {
    if (!paymentOrder) return;
    if (!paymentOrder.gatewayConfigured) {
      setErrorMsg(
        'Online payment is temporarily unavailable. Your slot is still held — please try again shortly or contact support.'
      );
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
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
        facilityName: location.name,
        customerEmail: profile?.email,
        customerName: profile?.fullName,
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
      setStep('confirmed');
      try {
        const qr = await apiRequest<{ token: string; expiresAt: string }>(
          `/api/bookings/${res.booking.id}/qr-pass?purpose=entry`
        );
        setSignedQrPass(qr);
      } catch (qrErr) {
        setQrPassError(
          qrErr instanceof Error ? qrErr.message : 'Server-signed QR pass is unavailable.'
        );
      }
      notify('Payment verified — your reservation is confirmed.', 'success');
      onCompleted();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Payment verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const chosenSlot = slots.find((s) => s.id === selectedSlotId) || null;
  const openCount = slots.filter((s) => s.bookable).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-2xl rounded-2xl bg-[#111A1E] border border-[#32383B]/90 shadow-2xl overflow-hidden my-auto">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#222A2E] flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-xs font-mono text-[#1CD4C6]">
              {location.code} · {formatCurrency(location.hourlyRateCents, location.currency)}/hr
            </div>
            <h2 className="text-lg font-bold text-white truncate mt-0.5">
              Book Slot at {location.name}
            </h2>
            <p className="text-xs text-[#8B9BA3] truncate">{location.address}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[#8B9BA3] hover:text-white hover:bg-[#222A2E] transition-colors cursor-pointer shrink-0"
            aria-label="Close booking modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Clean 3-Step Flow Indicator */}
        {profile && (
          <div className="px-6 py-2.5 bg-[#111A1E] border-b border-[#222A2E]/80 flex items-center justify-between text-xs">
            {(
              [
                { id: 'configure', label: '01. Slot & Vehicle' },
                { id: 'checkout', label: '02. Verified Checkout' },
                { id: 'confirmed', label: '03. QR Entry Pass' },
              ] as const
            ).map((item, idx) => {
              const stepOrder = ['configure', 'checkout', 'confirmed'];
              const currentIdx = stepOrder.indexOf(step);
              const isActive = item.id === step;
              const isDone = idx < currentIdx;
              return (
                <div
                  key={item.id}
                  className={`flex items-center gap-1.5 font-medium whitespace-nowrap ${
                    isActive
                      ? 'text-[#1CD4C6]'
                      : isDone
                        ? 'text-emerald-400'
                        : 'text-[#5C6D75]'
                  }`}
                >
                  <span>{item.label}</span>
                </div>
              );
            })}
          </div>
        )}

        {/* Auth Gate if not signed in */}
        {!profile ? (
          <div className="p-8 text-center space-y-4">
            <ShieldCheck className="w-10 h-10 text-[#1CD4C6] mx-auto" />
            <div className="space-y-1">
              <h3 className="text-base font-semibold text-white">Sign in to reserve a parking slot</h3>
              <p className="text-sm text-[#8B9BA3] max-w-md mx-auto">
                Authenticate with your account to register vehicles, lock slots transactionally, and
                manage your parking entry pass.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              {onRequestAuth ? (
                <button
                  type="button"
                  onClick={onRequestAuth}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-5 py-2.5 text-sm font-bold text-[#0B1215] transition-colors cursor-pointer"
                >
                  Sign In / Create Account
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void signInWithGoogle()}
                  className="inline-flex items-center gap-2 rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-5 py-2.5 text-sm font-bold text-[#0B1215] transition-colors cursor-pointer"
                >
                  Sign in with Google
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="p-6 space-y-5 max-h-[78vh] overflow-y-auto">
            {errorMsg && (
              <div className="rounded-lg bg-rose-500/10 border border-rose-500/40 px-4 py-3 text-xs text-rose-200 flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            {/* STEP 1: CONFIGURE */}
            {step === 'configure' && (
              <>
                {/* Booking Mode & Duration Row */}
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <span className="text-xs font-medium text-[#B7C4C9]">Booking Mode</span>
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#111A1E] border border-[#222A2E]">
                      <button
                        type="button"
                        onClick={() => setBookingType('instant')}
                        className={`py-2 px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          bookingType === 'instant'
                            ? 'bg-[#15B8AB] text-[#0B1215]'
                            : 'text-[#8B9BA3] hover:text-white'
                        }`}
                      >
                        Instant Arrival
                      </button>
                      <button
                        type="button"
                        onClick={() => setBookingType('advance')}
                        className={`py-2 px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          bookingType === 'advance'
                            ? 'bg-[#15B8AB] text-[#0B1215]'
                            : 'text-[#8B9BA3] hover:text-white'
                        }`}
                      >
                        Advance Reserve
                      </button>
                    </div>
                  </div>

                  <label className="space-y-1.5">
                    <span className="text-xs font-medium text-[#B7C4C9] flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[#1CD4C6]" />
                      Duration
                    </span>
                    <select
                      value={durationHours}
                      onChange={(e) => setDurationHours(Number(e.target.value))}
                      className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2.5 text-sm font-mono text-white cursor-pointer"
                    >
                      {DURATION_OPTIONS.map((hrs) => {
                        const costCents = hrs * location.hourlyRateCents;
                        return (
                          <option key={hrs} value={hrs}>
                            {hrs} {hrs === 1 ? 'Hour' : 'Hours'} —{' '}
                            {formatCurrency(costCents, location.currency)}
                          </option>
                        );
                      })}
                    </select>
                  </label>
                </div>

                {/* Advance Arrival Time Picker (when advance mode selected) */}
                {bookingType === 'advance' && (
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[#B7C4C9] flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[#1CD4C6]" />
                      Scheduled Arrival Date &amp; Time
                    </span>
                    <input
                      type="datetime-local"
                      value={advanceStartStr}
                      min={toLocalDateTimeInput(new Date())}
                      onChange={(e) => setAdvanceStartStr(e.target.value)}
                      className="w-full rounded-lg bg-[#111A1E] border border-[#32383B] px-3 py-2 text-sm text-white"
                    />
                  </label>
                )}

                {/* Vehicle Selection */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#B7C4C9] flex items-center gap-1.5">
                      <Car className="w-3.5 h-3.5 text-[#1CD4C6]" />
                      Select Vehicle
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddVehicle((v) => !v)}
                      className="text-xs text-[#1CD4C6] hover:text-[#1CD4C6] flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {showAddVehicle ? 'Use Saved Vehicle' : 'Register New Vehicle'}
                    </button>
                  </div>

                  {showAddVehicle ? (
                    <form
                      onSubmit={handleQuickAddVehicle}
                      className="rounded-xl bg-[#111A1E] border border-[#32383B]/90 p-4 space-y-3"
                    >
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                        <input
                          required
                          placeholder="Plate (e.g. 8SLX429)"
                          value={newPlate}
                          onChange={(e) => setNewPlate(e.target.value)}
                          className="rounded-md bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white uppercase font-mono"
                        />
                        <select
                          value={newType}
                          onChange={(e) =>
                            setNewType(e.target.value as 'car' | 'suv' | 'motorcycle')
                          }
                          className="rounded-md bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                        >
                          <option value="car">Car / Sedan</option>
                          <option value="suv">SUV</option>
                          <option value="motorcycle">Motorcycle</option>
                        </select>
                        <input
                          required
                          placeholder="Make (e.g. Honda)"
                          value={newMake}
                          onChange={(e) => setNewMake(e.target.value)}
                          className="rounded-md bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                        />
                        <input
                          required
                          placeholder="Model (e.g. Civic)"
                          value={newModel}
                          onChange={(e) => setNewModel(e.target.value)}
                          className="rounded-md bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                        />
                        <input
                          required
                          placeholder="Color"
                          value={newColor}
                          onChange={(e) => setNewColor(e.target.value)}
                          className="rounded-md bg-[#111A1E] border border-[#32383B] px-3 py-2 text-white"
                        />
                        <button
                          type="submit"
                          disabled={savingVehicle}
                          className="rounded-md bg-[#15B8AB] hover:bg-[#1CD4C6] text-[#0B1215] font-bold px-3 py-2 cursor-pointer disabled:opacity-50"
                        >
                          {savingVehicle ? 'Saving...' : 'Save Vehicle'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="grid sm:grid-cols-2 gap-2">
                      {vehicles.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => setSelectedVehicleId(v.id)}
                          className={`flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                            selectedVehicleId === v.id
                              ? 'bg-[#15B8AB]/15 border-[#1CD4C6] text-white'
                              : 'bg-[#111A1E] border-[#222A2E] text-[#B7C4C9] hover:border-[#3C4A50]'
                          }`}
                        >
                          <div>
                            <div className="font-mono text-xs font-bold">{v.plateNumber}</div>
                            <div className="text-[11px] text-[#8B9BA3]">
                              {v.make} {v.model} · {v.vehicleType.toUpperCase()}
                            </div>
                          </div>
                          {selectedVehicleId === v.id && (
                            <CheckCircle2 className="w-4 h-4 text-[#1CD4C6] shrink-0" />
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Live Zone-Grouped Slot Picker */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#B7C4C9]">
                      Choose Available Parking Slot
                    </span>
                    <span className="text-emerald-400 font-mono tabular-nums">
                      {openCount} open for this window
                    </span>
                  </div>

                  {loadingSlots ? (
                    <div className="py-6 flex items-center justify-center gap-2 text-xs text-[#8B9BA3]">
                      <Loader2 className="w-4 h-4 animate-spin text-[#1CD4C6]" />
                      Checking real-time slot availability...
                    </div>
                  ) : slots.length === 0 ? (
                    <div className="rounded-lg bg-[#111A1E] border border-[#222A2E] p-4 text-xs text-[#8B9BA3]">
                      No slots match your selected vehicle type at this facility.
                    </div>
                  ) : (
                    <div className="space-y-3 max-h-56 overflow-y-auto pr-1">
                      {groupedSlots.map(([zoneLabel, zoneSlots]) => (
                        <div
                          key={zoneLabel}
                          className="rounded-xl bg-[#111A1E] border border-[#222A2E]/90 p-3 space-y-2.5"
                        >
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-medium text-[#B7C4C9]">{zoneLabel}</span>
                            <span className="text-[#5C6D75] tabular-nums">
                              {zoneSlots.filter((s) => s.bookable).length}/{zoneSlots.length} free
                            </span>
                          </div>
                          <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                            {zoneSlots.map((slot) => {
                              const selected = selectedSlotId === slot.id;
                              return (
                                <button
                                  key={slot.id}
                                  type="button"
                                  disabled={!slot.bookable}
                                  onClick={() => setSelectedSlotId(slot.id)}
                                  title={
                                    slot.unavailableReason || `${slot.zoneName} (${slot.floor})`
                                  }
                                  className={`rounded-lg border px-2.5 py-2 text-center transition-colors ${
                                    !slot.bookable
                                      ? 'bg-[#0A0D14] border-[#222A2E]/70 text-[#5C6D75] cursor-not-allowed'
                                      : selected
                                        ? 'bg-[#15B8AB] border-[#1CD4C6] text-[#0B1215] cursor-pointer shadow-sm'
                                        : 'bg-[#111A1E] border-[#32383B]/80 text-[#F2F6F8] hover:border-[#1CD4C6]/70 cursor-pointer'
                                  }`}
                                >
                                  <div className="font-mono text-xs font-bold">{slot.slotCode}</div>
                                  <div
                                    className={`text-[10px] mt-0.5 uppercase font-medium ${
                                      !slot.bookable
                                        ? 'text-rose-400/70'
                                        : selected
                                          ? 'text-[#0B1215]'
                                          : 'text-[#8B9BA3]'
                                    }`}
                                  >
                                    {slot.bookable ? slot.vehicleType : 'Busy'}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Price & Continue */}
                <div className="pt-3 border-t border-[#222A2E] flex items-center justify-between gap-4">
                  <div>
                    <div className="text-xs text-[#8B9BA3]">
                      Estimated Total ({durationHours}h ·{' '}
                      {formatCurrency(location.hourlyRateCents, location.currency)}/hr)
                    </div>
                    <div className="font-mono text-xl font-bold text-white tabular-nums">
                      {formatCurrency(estimatedCents, location.currency)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={onClose}
                      className="rounded-lg border border-[#32383B] px-4 py-2.5 text-xs font-semibold text-[#B7C4C9] hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={submitting || !selectedSlotId || !selectedVehicleId}
                      onClick={() => void handleCreateReservation()}
                      className="rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] disabled:bg-[#222A2E] disabled:text-[#8B9BA3] px-5 py-2.5 text-sm font-bold text-[#0B1215] transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {submitting ? 'Reserving Slot...' : 'Continue to Payment'}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* STEP 2: RAZORPAY TEST MODE CHECKOUT */}
            {step === 'checkout' && pendingBooking && paymentOrder && (
              <div className="space-y-4">
                <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-2.5 text-sm">
                  <div className="flex items-center justify-between">
                    <span className="text-[#8B9BA3]">Booking Reference</span>
                    <span className="font-mono font-bold text-[#1CD4C6]">
                      {pendingBooking.bookingRef}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#8B9BA3]">Assigned Slot</span>
                    <span className="font-mono text-white">
                      {chosenSlot?.slotCode} ({chosenSlot?.floor})
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#8B9BA3]">Vehicle</span>
                    <span className="font-mono text-white">
                      {selectedVehicle?.plateNumber} · {selectedVehicle?.make}{' '}
                      {selectedVehicle?.model}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#8B9BA3]">Window</span>
                    <span className="text-[#DCE6E9] text-xs tabular-nums">
                      {formatDateTime(pendingBooking.startTime)} →{' '}
                      {formatDateTime(pendingBooking.endTime)}
                    </span>
                  </div>
                  <div className="pt-2 border-t border-[#222A2E] flex items-center justify-between">
                    <span className="font-semibold text-white">Authoritative Total</span>
                    <span className="font-mono text-xl font-bold text-emerald-400 tabular-nums">
                      {formatCurrency(paymentOrder.amountCents, paymentOrder.currency)}
                    </span>
                  </div>
                </div>

                <div className="rounded-xl bg-[#111A1E] border border-[#222A2E] p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#DCE6E9] flex items-center gap-1.5">
                      <CreditCard className="w-3.5 h-3.5 text-[#1CD4C6]" />
                      Secure payment
                    </span>
                    {paymentOrder.mode !== 'live' && (
                      <span className="rounded-full border border-[#1CD4C6]/25 bg-[#1CD4C6]/10 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-[#1CD4C6]">
                        Test mode
                      </span>
                    )}
                  </div>
                  {paymentOrder.gatewayConfigured ? (
                    <p className="text-[#8B9BA3]">
                      You will complete payment in Razorpay's secure window. Your slot is confirmed
                      only after the payment is verified on our server.
                    </p>
                  ) : (
                    <p className="text-amber-300">
                      Online payment is temporarily unavailable. Your slot stays held — please try
                      again shortly or contact support.
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 pt-2">
                  <button
                    type="button"
                    disabled={submitting || cancellingHold}
                    onClick={() => void handleCancelPendingHold()}
                    className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-4 py-2.5 text-xs font-semibold text-rose-300 cursor-pointer disabled:opacity-50"
                  >
                    {cancellingHold ? 'Releasing...' : 'Cancel Hold'}
                  </button>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      disabled={submitting || cancellingHold}
                      onClick={onClose}
                      className="rounded-lg border border-[#32383B] px-4 py-2.5 text-xs font-semibold text-[#B7C4C9] hover:text-white cursor-pointer"
                    >
                      Pay Later
                    </button>
                    <button
                      type="button"
                      disabled={submitting || cancellingHold || !paymentOrder.gatewayConfigured}
                      onClick={() => void handleVerifyPayment()}
                      className="rounded-lg bg-emerald-500 hover:bg-emerald-400 px-5 py-2.5 text-sm font-bold text-[#0B1215] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {submitting
                        ? 'Verifying with Razorpay...'
                        : `Pay ${formatCurrency(
                            paymentOrder.amountCents,
                            paymentOrder.currency
                          )} securely`}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 3: CONFIRMED PASS */}
            {step === 'confirmed' && pendingBooking && (
              <div className="text-center space-y-5 py-2">
                <div className="inline-flex items-center gap-2 text-emerald-400 font-semibold text-sm">
                  <CheckCircle2 className="w-5 h-5" />
                  Booking Confirmed &amp; Payment Verified
                </div>

                {signedQrPass ? (
                  <div className="space-y-2">
                    <div className="inline-block bg-white p-4 rounded-xl border border-[#15B8AB]/30">
                      <div className="text-[11px] font-semibold text-[#15B8AB] mb-1.5">Gate Entry Pass</div>
                      <QRCodeSVG value={signedQrPass.token} size={160} />
                    </div>
                    <p className="text-[11px] font-mono text-[#1CD4C6]">
                      Server-signed gate token · Expires {formatDateTime(signedQrPass.expiresAt)} · for walk-in entry only — not a payment QR
                    </p>
                  </div>
                ) : (
                  <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200">
                    {qrPassError ||
                      'Your gate entry pass could not be generated right now. Your payment is confirmed — please reload this reservation to view the pass.'}
                  </div>
                )}

                <div className="space-y-1">
                  <div className="font-mono text-lg font-bold text-white">
                    {pendingBooking.bookingRef}
                  </div>
                  <p className="text-xs text-[#8B9BA3]">
                    Slot {chosenSlot?.slotCode} · {location.name} · Present your signed QR pass at
                    the parking gate.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                  <a
                    href={buildGoogleMapsNavigationUrl({
                      destinationLat: location.latitude,
                      destinationLng: location.longitude,
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg border border-[#32383B] bg-[#111A1E] hover:border-[#1CD4C6] px-4 py-2.5 text-xs font-semibold text-[#1CD4C6]"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Navigate in Google Maps
                  </a>
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg bg-[#15B8AB] hover:bg-[#1CD4C6] px-5 py-2.5 text-xs font-bold text-[#0B1215] cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
