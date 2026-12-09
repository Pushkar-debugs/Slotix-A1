import {
  boolean,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  bookings,
  parkingLocations,
  parkingSessions,
  parkingSlots,
  profiles,
  supportReports,
} from './schema.ts';

// Phase 12 tables. Every table below is additive; no existing table is rewritten.
// Physical DDL (indexes + foreign keys) is applied idempotently by
// src/server/featureSchema.ts at server startup.

// Admin-managed parking categories (Two Wheeler, Four Wheeler, Reserved, Accessible…)
export const parkingCategories = pgTable(
  'parking_categories',
  {
    id: serial('id').primaryKey(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    vehicleType: text('vehicle_type').notNull().default('car'),
    hourlyRateCents: integer('hourly_rate_cents').notNull(),
    capacity: integer('capacity').notNull().default(0),
    description: text('description').default(''),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('parking_categories_active_idx').on(table.isActive)]
);

// Per-day facility operating hours (0 = Sunday … 6 = Saturday)
export const operatingHours = pgTable(
  'operating_hours',
  {
    id: serial('id').primaryKey(),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    dayOfWeek: integer('day_of_week').notNull(),
    openTime: text('open_time').notNull().default('00:00'),
    closeTime: text('close_time').notNull().default('23:59'),
    isClosed: boolean('is_closed').notNull().default(false),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex('operating_hours_location_day_idx').on(table.locationId, table.dayOfWeek)]
);

// Temporary facility closures that block new bookings
export const facilityClosures = pgTable(
  'facility_closures',
  {
    id: serial('id').primaryKey(),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    reason: text('reason').notNull().default(''),
    createdByProfileId: integer('created_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('facility_closures_location_idx').on(table.locationId, table.startsAt)]
);

// Parking extension requests with approval decision, timestamps and reason
export const parkingExtensions = pgTable(
  'parking_extensions',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id')
      .notNull()
      .references(() => parkingSessions.id, { onDelete: 'cascade' }),
    bookingId: integer('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    userProfileId: integer('user_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    additionalMinutes: integer('additional_minutes').notNull(),
    status: text('status').notNull().default('approved'), // 'approved' | 'rejected'
    previousExpectedExitTime: timestamp('previous_expected_exit_time', {
      withTimezone: true,
    }).notNull(),
    newExpectedExitTime: timestamp('new_expected_exit_time', { withTimezone: true }).notNull(),
    additionalChargeCents: integer('additional_charge_cents').notNull().default(0),
    decisionReason: text('decision_reason').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('parking_extensions_session_idx').on(table.sessionId)]
);

// Completed-session feedback & ratings (one per booking)
export const feedback = pgTable(
  'feedback',
  {
    id: serial('id').primaryKey(),
    bookingId: integer('booking_id')
      .notNull()
      .unique()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    sessionId: integer('session_id').references(() => parkingSessions.id, { onDelete: 'set null' }),
    userProfileId: integer('user_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(),
    comment: text('comment').default(''),
    adminNotes: text('admin_notes').default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('feedback_location_idx').on(table.locationId),
    index('feedback_user_idx').on(table.userProfileId),
  ]
);

// Emergency contact per customer (owner, assigned managers and admins only)
export const emergencyContacts = pgTable('emergency_contacts', {
  id: serial('id').primaryKey(),
  userProfileId: integer('user_profile_id')
    .notNull()
    .unique()
    .references(() => profiles.id, { onDelete: 'cascade' }),
  contactName: text('contact_name').notNull(),
  relationship: text('relationship').notNull().default('Family'),
  phone: text('phone').notNull(),
  alternatePhone: text('alternate_phone').default(''),
  notes: text('notes').default(''),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Support ticket conversation thread
export const supportMessages = pgTable(
  'support_messages',
  {
    id: serial('id').primaryKey(),
    reportId: integer('report_id')
      .notNull()
      .references(() => supportReports.id, { onDelete: 'cascade' }),
    authorProfileId: integer('author_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    authorRole: text('author_role').notNull(),
    body: text('body').notNull(),
    isInternal: boolean('is_internal').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('support_messages_report_idx').on(table.reportId, table.createdAt)]
);

// Booking disputes requiring manager investigation
export const bookingDisputes = pgTable(
  'booking_disputes',
  {
    id: serial('id').primaryKey(),
    disputeRef: text('dispute_ref').notNull().unique(),
    bookingId: integer('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    raisedByProfileId: integer('raised_by_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    category: text('category').notNull().default('charge_disagreement'),
    description: text('description').notNull(),
    status: text('status').notNull().default('open'), // 'open' | 'investigating' | 'resolved' | 'rejected'
    resolutionNotes: text('resolution_notes').default(''),
    resolvedByProfileId: integer('resolved_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('booking_disputes_location_idx').on(table.locationId, table.status)]
);

// Eligible booking modification requests (approved/rejected by managers)
export const bookingModificationRequests = pgTable(
  'booking_modification_requests',
  {
    id: serial('id').primaryKey(),
    bookingId: integer('booking_id')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    userProfileId: integer('user_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    requestedStartTime: timestamp('requested_start_time', { withTimezone: true }).notNull(),
    requestedEndTime: timestamp('requested_end_time', { withTimezone: true }).notNull(),
    requestedSlotId: integer('requested_slot_id').references(() => parkingSlots.id, {
      onDelete: 'set null',
    }),
    reason: text('reason').notNull().default(''),
    status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'rejected'
    reviewedByProfileId: integer('reviewed_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    reviewNotes: text('review_notes').default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('booking_mod_requests_location_idx').on(table.locationId, table.status)]
);

// Verified occupancy checks for incorrectly occupied slots
export const occupancyVerifications = pgTable(
  'occupancy_verifications',
  {
    id: serial('id').primaryKey(),
    sessionId: integer('session_id').references(() => parkingSessions.id, { onDelete: 'cascade' }),
    slotId: integer('slot_id')
      .notNull()
      .references(() => parkingSlots.id, { onDelete: 'cascade' }),
    locationId: integer('location_id')
      .notNull()
      .references(() => parkingLocations.id, { onDelete: 'cascade' }),
    observedPlate: text('observed_plate').default(''),
    status: text('status').notNull().default('mismatch'), // 'matches' | 'mismatch' | 'corrected'
    notes: text('notes').default(''),
    verifiedByProfileId: integer('verified_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('occupancy_verifications_location_idx').on(table.locationId, table.createdAt)]
);

// Slot allocation conflict investigations
export const slotConflictResolutions = pgTable(
  'slot_conflict_resolutions',
  {
    id: serial('id').primaryKey(),
    slotId: integer('slot_id')
      .notNull()
      .references(() => parkingSlots.id, { onDelete: 'cascade' }),
    bookingIdA: integer('booking_id_a')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    bookingIdB: integer('booking_id_b')
      .notNull()
      .references(() => bookings.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('resolved'), // 'open' | 'resolved'
    resolutionNotes: text('resolution_notes').notNull(),
    resolvedByProfileId: integer('resolved_by_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('slot_conflict_resolutions_slot_idx').on(table.slotId)]
);

// In-app notifications (extension decisions, support replies, overstay alerts)
export const notifications = pgTable(
  'notifications',
  {
    id: serial('id').primaryKey(),
    recipientProfileId: integer('recipient_profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    category: text('category').notNull().default('general'),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    entityType: text('entity_type').default(''),
    entityId: text('entity_id').default(''),
    isRead: boolean('is_read').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('notifications_recipient_idx').on(table.recipientProfileId, table.isRead)]
);

// Real backup operation history (status is never faked)
export const backupRecords = pgTable('backup_records', {
  id: serial('id').primaryKey(),
  requestedByProfileId: integer('requested_by_profile_id').references(() => profiles.id, {
    onDelete: 'set null',
  }),
  status: text('status').notNull().default('running'), // 'running' | 'completed' | 'failed'
  fileName: text('file_name').default(''),
  sizeBytes: integer('size_bytes').default(0),
  errorMessage: text('error_message').default(''),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
});
