import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

// 1. User profiles & application roles (linked to Firebase Auth UID)
export const profiles = pgTable(
  'profiles',
  {
    id: serial('id').primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull().unique(),
    fullName: text('full_name').notNull(),
    phone: text('phone').default(''),
    role: text('role').notNull().default('normal_user'), // 'normal_user' | 'parking_manager' | 'admin'
    status: text('status').notNull().default('active'), // 'active' | 'suspended'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('profiles_role_idx').on(table.role)]
);

// 1b. Local (non-Firebase) sign-in credentials; one row per password account.
//     Additive table: Google/Firebase accounts simply have no row here.
export const localCredentials = pgTable(
  'local_credentials',
  {
    id: serial('id').primaryKey(),
    profileId: integer('profile_id')
      .notNull()
      .unique()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    email: text('email').notNull().unique(),
    username: text('username').notNull().default(''),
    passwordHash: text('password_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  },
  (table) => [index('local_credentials_profile_idx').on(table.profileId)]
);

// 2. Parking locations with verified latitude & longitude coordinates
export const parkingLocations = pgTable(
  'parking_locations',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    address: text('address').notNull(),
    city: text('city').notNull(),
    latitude: doublePrecision('latitude').notNull(),
    longitude: doublePrecision('longitude').notNull(),
    hourlyRateCents: integer('hourly_rate_cents').notNull(),
    currency: text('currency').notNull().default('INR'),
    openingHours: text('opening_hours').notNull().default('24/7'),
    isOpen247: boolean('is_open_247').notNull().default(true),
    status: text('status').notNull().default('active'), // 'active' | 'maintenance' | 'inactive'
    supportedVehicleTypes: text('supported_vehicle_types').notNull().default('["car","suv","motorcycle"]'),
    description: text('description').default(''),
    isDemoData: boolean('is_demo_data').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('parking_locations_status_idx').on(table.status),
    index('parking_locations_coords_idx').on(table.latitude, table.longitude),
  ]
);

// 3. Manager-to-Location access assignments (enforces assigned-location-only access)
export const managerLocationAssignments = pgTable(
  'manager_location_assignments',
  {
    id: serial('id').primaryKey(),
    managerProfileId: integer('manager_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    active: boolean('active').notNull().default(true),
    assignedAt: timestamp('assigned_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('manager_location_unique_idx').on(table.managerProfileId, table.locationId),
  ]
);

// 4. Parking zones/floors within a location
export const parkingZones = pgTable(
  'parking_zones',
  {
    id: serial('id').primaryKey(),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    floor: text('floor').notNull().default('Level 1'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('parking_zones_location_idx').on(table.locationId)]
);

// 5. Individual parking slots
export const parkingSlots = pgTable(
  'parking_slots',
  {
    id: serial('id').primaryKey(),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    zoneId: integer('zone_id')
      .notNull()
      .references(() => parkingZones.id, { onDelete: 'cascade' }),
    slotCode: text('slot_code').notNull(),
    // Optional admin-managed category link. The physical foreign key is created by
    // src/server/featureSchema.ts (kept as a plain integer here to avoid a
    // circular module import between schema.ts and opsSchema.ts).
    categoryId: integer('category_id'),
    vehicleType: text('vehicle_type').notNull().default('car'), // 'car' | 'suv' | 'motorcycle'
    operationalStatus: text('operational_status').notNull().default('available'), // 'available' | 'occupied' | 'reserved' | 'maintenance'
    overrideReason: text('override_reason').default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('parking_slots_location_code_idx').on(table.locationId, table.slotCode),
    index('parking_slots_location_status_idx').on(table.locationId, table.operationalStatus),
  ]
);

// 6. Customer registered vehicles
export const vehicles = pgTable(
  'vehicles',
  {
    id: serial('id').primaryKey(),
    ownerProfileId: integer('owner_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    plateNumber: text('plate_number').notNull(),
    vehicleType: text('vehicle_type').notNull().default('car'), // 'car' | 'suv' | 'motorcycle'
    make: text('make').notNull(),
    model: text('model').notNull(),
    color: text('color').notNull().default('Silver'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('vehicles_owner_idx').on(table.ownerProfileId),
    uniqueIndex('vehicles_owner_plate_idx').on(table.ownerProfileId, table.plateNumber),
  ]
);

// 7. Bookings (instant & advance reservations with transaction-safe overlap checks)
export const bookings = pgTable(
  'bookings',
  {
    id: serial('id').primaryKey(),
    bookingRef: text('booking_ref').notNull().unique(),
    userProfileId: integer('user_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    vehicleId: integer('vehicle_id')
      .notNull()
      .references(() => vehicles.id, { onDelete: 'restrict' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'restrict' }),
    slotId: integer('slot_id')
      .notNull()
      .references(() => parkingSlots.id, { onDelete: 'restrict' }),
    bookingType: text('booking_type').notNull().default('instant'), // 'instant' | 'advance'
    startTime: timestamp('start_time', { withTimezone: true }).notNull(),
    endTime: timestamp('end_time', { withTimezone: true }).notNull(),
    totalAmountCents: integer('total_amount_cents').notNull(),
    currency: text('currency').notNull().default('INR'),
    status: text('status').notNull().default('pending_payment'), // 'pending_payment' | 'confirmed' | 'active' | 'completed' | 'cancelled'
    paymentStatus: text('payment_status').notNull().default('unpaid'), // 'unpaid' | 'pending' | 'paid' | 'refunded' | 'failed'
    cancellationReason: text('cancellation_reason').default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('bookings_user_idx').on(table.userProfileId),
    index('bookings_slot_window_idx').on(table.slotId, table.startTime, table.endTime),
    index('bookings_location_idx').on(table.locationId),
  ]
);

// 8. Parking Sessions (entry-to-exit visit lifecycle with authoritative server timestamps)
export const parkingSessions = pgTable(
  'parking_sessions',
  {
    id: serial('id').primaryKey(),
    bookingId: integer('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    userProfileId: integer('user_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    vehicleId: integer('vehicle_id')
      .notNull()
      .references(() => vehicles.id, { onDelete: 'restrict' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'restrict' }),
    slotId: integer('slot_id')
      .notNull()
      .references(() => parkingSlots.id, { onDelete: 'restrict' }),
    entryTime: timestamp('entry_time', { withTimezone: true }).notNull(),
    expectedExitTime: timestamp('expected_exit_time', { withTimezone: true }).notNull(),
    exitTime: timestamp('exit_time', { withTimezone: true }),
    extendedMinutes: integer('extended_minutes').notNull().default(0),
    additionalChargeCents: integer('additional_charge_cents').notNull().default(0),
    finalChargeCents: integer('final_charge_cents').notNull().default(0),
    status: text('status').notNull().default('active'), // 'active' | 'completed'
    entryMethod: text('entry_method').notNull().default('qr_pass'), // 'qr_pass' | 'manager_verify' | 'anpr'
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('parking_sessions_user_idx').on(table.userProfileId),
    index('parking_sessions_location_idx').on(table.locationId),
  ]
);

// 9. Payments (tokenized provider references only; never stores raw card numbers)
export const payments = pgTable(
  'payments',
  {
    id: serial('id').primaryKey(),
    bookingId: integer('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    sessionId: integer('session_id').references(() => parkingSessions.id, { onDelete: 'set null' }),
    userProfileId: integer('user_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'restrict' }),
    amountCents: integer('amount_cents').notNull(),
    currency: text('currency').notNull().default('INR'),
    provider: text('provider').notNull().default('slotix_hosted_checkout'),
    providerReference: text('provider_reference').notNull().unique(),
    gatewayOrderId: text('gateway_order_id'),
    gatewayPaymentId: text('gateway_payment_id'),
    gatewayRefundId: text('gateway_refund_id'),
    gatewayMode: text('gateway_mode').notNull().default('test'),
    paymentMethodLabel: text('payment_method_label').notNull().default('Hosted Tokenized Checkout'),
    status: text('status').notNull().default('pending'), // 'pending' | 'verified' | 'failed' | 'refund_pending' | 'refunded'
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('payments_user_idx').on(table.userProfileId),
    index('payments_location_idx').on(table.locationId),
  ]
);

// 9b. Idempotent Razorpay Webhook Event Ledger (Phase 7 migration 002)
export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    id: serial('id').primaryKey(),
    provider: text('provider').notNull().default('razorpay'),
    eventId: text('event_id').notNull().unique(),
    eventType: text('event_type').notNull(),
    gatewayOrderId: text('gateway_order_id'),
    gatewayPaymentId: text('gateway_payment_id'),
    bookingId: integer('booking_id').references(() => bookings.id, { onDelete: 'set null' }),
    processingStatus: text('processing_status').notNull().default('processed'),
    payloadHash: text('payload_hash').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('payment_webhook_events_booking_idx').on(table.bookingId),
    index('payment_webhook_events_order_idx').on(table.gatewayOrderId),
  ]
);

// 9c. QR Gate Token Replay & Entry/Exit Audit Ledger (Phase 7 migration 002)
export const qrGateEvents = pgTable(
  'qr_gate_events',
  {
    id: serial('id').primaryKey(),
    tokenJti: text('token_jti').notNull().unique(),
    purpose: text('purpose').notNull(), // 'entry' | 'exit'
    bookingId: integer('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    sessionId: integer('session_id').references(() => parkingSessions.id, { onDelete: 'set null' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    slotId: integer('slot_id')
      .notNull()
      .references(() => parkingSlots.id, { onDelete: 'cascade' }),
    verifiedByProfileId: integer('verified_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    actorRole: text('actor_role').notNull(),
    issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    verifiedAt: timestamp('verified_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('qr_gate_events_booking_idx').on(table.bookingId),
    index('qr_gate_events_location_time_idx').on(table.locationId, table.verifiedAt),
  ]
);

// 10. Customer support reports, problems and help reports
export const supportReports = pgTable(
  'support_reports',
  {
    id: serial('id').primaryKey(),
    reportRef: text('report_ref').notNull().unique(),
    userProfileId: integer('user_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    locationId: integer('location_id').references(() => parkingLocations.id, { onDelete: 'set null' }),
    bookingId: integer('booking_id').references(() => bookings.id, { onDelete: 'set null' }),
    category: text('category').notNull().default('booking_issue'), // 'booking_issue' | 'payment_issue' | 'facility_issue' | 'entry_exit' | 'other'
    priority: text('priority').notNull().default('medium'), // 'low' | 'medium' | 'high'
    subject: text('subject').notNull(),
    description: text('description').notNull(),
    status: text('status').notNull().default('open'), // 'open' | 'in_review' | 'resolved' | 'closed'
    resolutionNotes: text('resolution_notes').default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('support_reports_user_idx').on(table.userProfileId)]
);

// 11. RTSP Camera Registry (RTSP/ONVIF cameras for ANPR plate scanning)
export const cameras = pgTable(
  'cameras',
  {
    id: serial('id').primaryKey(),
    sourceCameraId: text('source_camera_id').notNull().unique(),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    zoneId: integer('zone_id').references(() => parkingZones.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    rtspUrl: text('rtsp_url').default(''),
    // 'rtsp' (live camera) or 'video' (uploaded demo traffic video).
    sourceType: text('source_type').notNull().default('rtsp'),
    videoPath: text('video_path').default(''),
    videoOriginalName: text('video_original_name').default(''),
    // Camera sign-in (HTTP Basic/Digest protected RTSP servers). Never returned by the API.
    username: text('username').default(''),
    password: text('password').default(''),
    protocol: text('protocol').notNull().default('RTSP'),
    // 'entry' | 'exit' | 'both' — required for automatic entry/exit automation.
    direction: text('direction').notNull().default('both'),
    enabled: boolean('enabled').notNull().default(false),
    status: text('status').notNull().default('disabled'), // 'disabled' | 'enabled' | 'online' | 'offline' | 'error'
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('cameras_location_idx').on(table.locationId),
  ]
);

// 12. Normalized AI CCTV detection events (deduplicated strictly by sourceEventId)
export const cctvEvents = pgTable(
  'cctv_events',
  {
    id: serial('id').primaryKey(),
    sourceSystem: text('source_system').notNull().default('rtsp-anpr'),
    sourceCameraId: text('source_camera_id').notNull(),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    sourceEventId: text('source_event_id').notNull().unique(),
    eventType: text('event_type').notNull(), // 'vehicle_entry' | 'vehicle_exit' | 'plate_read' | 'occupancy_change' | 'mismatch_alert'
    eventTimestamp: timestamp('event_timestamp', { withTimezone: true }).notNull(),
    confidence: doublePrecision('confidence').notNull(),
    plateText: text('plate_text').default(''),
    matchedBookingRef: text('matched_booking_ref').default(''),
    reviewStatus: text('review_status').notNull().default('pending'), // 'pending' | 'confirmed' | 'dismissed' | 'escalated'
    reviewedByProfileId: integer('reviewed_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    reviewNotes: text('review_notes').default(''),
    evidenceReference: text('evidence_reference').default(''),
    // Evidence images captured by the ANPR pipeline (relative storage paths).
    vehicleImageRef: text('vehicle_image_ref').default(''),
    plateImageRef: text('plate_image_ref').default(''),
    // 'unmatched' | 'booking_matched' | 'session_open' | 'session_closed' | 'no_slot'
    matchStatus: text('match_status').default('unmatched'),
    sessionId: integer('session_id').references(() => parkingSessions.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('cctv_events_location_idx').on(table.locationId),
    index('cctv_events_review_idx').on(table.reviewStatus),
  ]
);

// 13. Operational & Shift Handover Reports
export const operationalReports = pgTable(
  'operational_reports',
  {
    id: serial('id').primaryKey(),
    locationId: integer('location_id').references(() => parkingLocations.id, { onDelete: 'cascade' }),
    createdByProfileId: integer('created_by_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    reportType: text('report_type').notNull().default('shift_handover'), // 'shift_handover' | 'daily_summary' | 'occupancy_audit'
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    metricsJson: text('metrics_json').notNull().default('{}'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('operational_reports_location_idx').on(table.locationId)]
);

// 14. System Security & Platform Configuration Settings (Admin-managed)
export const systemSettings = pgTable('system_settings', {
  id: serial('id').primaryKey(),
  key: text('key').notNull().unique(),
  value: text('value').notNull(),
  category: text('category').notNull().default('security'), // 'security' | 'booking_policy' | 'ai_cctv'
  description: text('description').notNull().default(''),
  updatedByProfileId: integer('updated_by_profile_id').references(() => profiles.id, {
    onDelete: 'set null',
  }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 15. Audit Logs (immutable traceable record of sensitive actions)
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    actorProfileId: integer('actor_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    actorEmail: text('actor_email').notNull(),
    actorRole: text('actor_role').notNull(),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    metadataJson: text('metadata_json').notNull().default('{}'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('audit_logs_created_idx').on(table.createdAt)]
);

// Relations
export const parkingLocationsRelations = relations(parkingLocations, ({ many }) => ({
  zones: many(parkingZones),
  slots: many(parkingSlots),
  managerAssignments: many(managerLocationAssignments),
}));

export const parkingZonesRelations = relations(parkingZones, ({ one, many }) => ({
  location: one(parkingLocations, {
    fields: [parkingZones.locationId],
    references: [parkingLocations.id],
  }),
  slots: many(parkingSlots),
}));

export const parkingSlotsRelations = relations(parkingSlots, ({ one }) => ({
  location: one(parkingLocations, {
    fields: [parkingSlots.locationId],
    references: [parkingLocations.id],
  }),
  zone: one(parkingZones, {
    fields: [parkingSlots.zoneId],
    references: [parkingZones.id],
  }),
}));

// Phase 12 additive tables (parking categories, extensions, feedback, support
// threads, disputes, modification requests, occupancy checks, conflicts,
// notifications, backup history). Defined in opsSchema.ts to keep this file
// readable; re-exported so the Drizzle client and routes see one schema.
export * from './opsSchema.ts';

