export type AppRole = 'normal_user' | 'parking_manager' | 'admin';

export interface UserProfile {
  id: number;
  uid: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: AppRole;
  status: string;
  createdAt?: string;
}

export interface AssignedLocationSummary {
  locationId: number;
  name: string;
  code: string;
}

export interface LocationSummary {
  id: number;
  code: string;
  name: string;
  address: string;
  status: string;
  isDemoData?: boolean;
  totalSlots: number;
  availableSlots: number;
  occupiedSlots: number;
  reservedSlots: number;
  maintenanceSlots: number;
  activeSessions: number;
  verifiedRevenueCents: number;
  pendingCctvReviews: number;
}

export interface AuthMeResponse {
  profile: UserProfile;
  effectiveRole: AppRole;
  assignedLocations: AssignedLocationSummary[];
  serverTime: string;
}

export type AvailabilityState = 'available' | 'limited' | 'full' | 'unavailable';

export interface ParkingLocation {
  id: number;
  code: string;
  name: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  hourlyRateCents: number;
  currency: string;
  openingHours: string;
  isOpen247: boolean;
  status: 'active' | 'maintenance' | 'inactive' | string;
  supportedVehicleTypes: string[];
  description: string;
  isDemoData: boolean;
  totalSlots: number;
  availableSlots: number;
  occupiedSlots: number;
  reservedSlots: number;
  maintenanceSlots: number;
  availabilityState: AvailabilityState;
  distanceKm: number | null;
}

export interface ParkingZone {
  id: number;
  locationId: number;
  name: string;
  floor: string;
}

export interface ParkingSlot {
  id: number;
  locationId: number;
  zoneId: number;
  slotCode: string;
  vehicleType: 'car' | 'suv' | 'motorcycle' | string;
  operationalStatus: 'available' | 'occupied' | 'reserved' | 'maintenance' | string;
  overrideReason?: string | null;
  updatedAt?: string;
}

export interface EvaluatedSlot {
  id: number;
  slotCode: string;
  zoneId: number;
  zoneName: string;
  floor: string;
  vehicleType: string;
  operationalStatus: string;
  bookable: boolean;
  unavailableReason: string | null;
}

export interface Vehicle {
  id: number;
  ownerProfileId: number;
  plateNumber: string;
  vehicleType: 'car' | 'suv' | 'motorcycle' | string;
  make: string;
  model: string;
  color: string;
  isDefault: boolean;
  createdAt: string;
}

export interface ParkingSession {
  id: number;
  bookingId: number;
  userProfileId: number;
  vehicleId: number;
  locationId: number;
  slotId: number;
  entryTime: string;
  expectedExitTime: string;
  exitTime: string | null;
  extendedMinutes: number;
  additionalChargeCents: number;
  finalChargeCents: number;
  status: 'active' | 'completed' | string;
  entryMethod: string;
}

export interface BookingRecord {
  id: number;
  bookingRef: string;
  userProfileId: number;
  vehicleId: number;
  locationId: number;
  slotId: number;
  bookingType: 'instant' | 'advance' | string;
  startTime: string;
  endTime: string;
  totalAmountCents: number;
  currency: string;
  status: 'pending_payment' | 'confirmed' | 'active' | 'completed' | 'cancelled' | string;
  paymentStatus: 'unpaid' | 'pending' | 'paid' | 'refunded' | 'failed' | string;
  cancellationReason?: string | null;
  createdAt: string;
  locationName: string;
  locationAddress?: string;
  locationLat?: number;
  locationLng?: number;
  hourlyRateCents?: number;
  slotCode: string;
  zoneName?: string;
  floor?: string;
  plateNumber: string;
  vehicleLabel: string;
  vehicleType: string;
  customerName?: string;
  customerEmail?: string;
  session: ParkingSession | null;
}

export interface PaymentIntentData {
  paymentId: number;
  bookingId: number;
  providerReference: string;
  amountCents: number;
  currency: string;
  signature: string;
}

export interface PaymentRecord {
  id: number;
  bookingId: number;
  sessionId: number | null;
  userProfileId: number;
  locationId: number;
  amountCents: number;
  currency: string;
  provider: string;
  providerReference: string;
  paymentMethodLabel: string;
  status: 'pending' | 'verified' | 'failed' | 'refunded' | string;
  verifiedAt: string | null;
  createdAt: string;
  bookingRef: string;
  locationName: string;
  customerEmail?: string;
}

export interface SupportReport {
  id: number;
  reportRef: string;
  userProfileId: number;
  locationId: number | null;
  bookingId: number | null;
  category: string;
  priority: string;
  subject: string;
  description: string;
  status: string;
  resolutionNotes: string | null;
  createdAt: string;
  customerName?: string;
  customerEmail?: string;
}

export interface CameraRecord {
  id: number;
  sourceCameraId: string;
  locationId: number;
  zoneId: number | null;
  name: string;
  rtspUrl: string;
  sourceType?: 'rtsp' | 'video';
  videoPath?: string | null;
  videoOriginalName?: string | null;
  hasVideo?: boolean;
  username?: string | null;
  hasCredentials?: boolean;
  protocol: string;
  enabled: boolean;
  status: string;
  direction?: 'entry' | 'exit' | 'both';
  lastSeenAt: string | null;
  locationName: string;
  zoneName?: string | null;
}

export interface CctvEventRecord {
  id: number;
  sourceSystem: string;
  sourceCameraId: string;
  locationId: number;
  sourceEventId: string;
  eventType: string;
  eventTimestamp: string;
  confidence: number;
  plateText: string | null;
  matchedBookingRef: string | null;
  reviewStatus: 'pending' | 'confirmed' | 'dismissed' | 'escalated' | string;
  reviewNotes: string | null;
  evidenceReference: string | null;
  locationName: string;
  cameraName?: string;
}

export interface OperationalReport {
  id: number;
  locationId: number;
  reportType: string;
  title: string;
  summary: string;
  metricsJson: string;
  createdAt: string;
  locationName: string;
  authorName: string;
}

export interface SystemSetting {
  id: number;
  key: string;
  value: string;
  category: string;
  description: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: number;
  actorEmail: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  metadataJson: string;
  createdAt: string;
}

export interface RouteAlternativeSummary {
  index: number;
  distanceMeters: number;
  durationMillis: number;
  isDefault: boolean;
  label: string;
}

export type RouteTravelMode = 'DRIVING' | 'WALKING' | 'BICYCLING' | 'TWO_WHEELER';
