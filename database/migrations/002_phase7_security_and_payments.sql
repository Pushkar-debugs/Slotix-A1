-- ==============================================================================
-- SLOTIX AI – PHASE 7 ADDITIVE, NON-DESTRUCTIVE SQL MIGRATION PROPOSAL
-- Target Database: Google Cloud SQL (PostgreSQL)
--
-- SAFETY GUARANTEES:
-- 1. Does NOT drop, truncate, or recreate any existing tables.
-- 2. Preserves all existing records (including the 8 seeded demo facilities).
-- 3. Uses IF NOT EXISTS so repeated manual runs are safe and idempotent.
--
-- MANUAL APPLICATION INSTRUCTIONS:
-- Review this file carefully, then execute it against your Cloud SQL PostgreSQL
-- database via psql, Cloud SQL Studio, or your approved DBA deployment pipeline:
--   psql "host=$SQL_HOST port=$SQL_PORT dbname=$SQL_DB_NAME user=$SQL_USER" \
--     -v ON_ERROR_STOP=1 -f database/migrations/002_phase7_security_and_payments.sql
--
-- NOTE: The current Phase 7 Express backend already operates safely on the existing
-- 15-table schema by recording Razorpay order IDs in payments.provider_reference
-- and tracking QR token nonces (jti) + webhook event IDs in audit_logs.
-- Applying this additive migration provides dedicated indexed columns & tables
-- for high-volume production gate and webhook throughput.
-- ==============================================================================

BEGIN;

-- 1. Dedicated Razorpay gateway identifiers on existing payments table
--    Reason: Separates Razorpay order_id, payment_id, and refund_id cleanly with
--    unique constraints so a single gateway payment cannot be bound to two bookings.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS gateway_order_id TEXT,
  ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT,
  ADD COLUMN IF NOT EXISTS gateway_refund_id TEXT,
  ADD COLUMN IF NOT EXISTS gateway_mode TEXT NOT NULL DEFAULT 'test';

CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_order_id_uidx
  ON payments (gateway_order_id)
  WHERE gateway_order_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_payment_id_uidx
  ON payments (gateway_payment_id)
  WHERE gateway_payment_id IS NOT NULL;

-- 2. Dedicated idempotency table for incoming Razorpay webhook deliveries
--    Reason: Guarantees O(1) indexed deduplication of retried x-razorpay-event-id
--    deliveries without scanning audit_logs.
CREATE TABLE IF NOT EXISTS payment_webhook_events (
  id SERIAL PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  gateway_order_id TEXT,
  gateway_payment_id TEXT,
  booking_id INTEGER REFERENCES bookings(id) ON DELETE SET NULL,
  processing_status TEXT NOT NULL DEFAULT 'processed',
  payload_hash TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS payment_webhook_events_booking_idx
  ON payment_webhook_events (booking_id);

CREATE INDEX IF NOT EXISTS payment_webhook_events_order_idx
  ON payment_webhook_events (gateway_order_id);

-- 3. Dedicated QR gate token replay & entry/exit audit ledger
--    Reason: Enforces database-level uniqueness on consumed QR token nonces (jti)
--    and provides fast per-facility entry/exit gate audit queries.
CREATE TABLE IF NOT EXISTS qr_gate_events (
  id SERIAL PRIMARY KEY,
  token_jti TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('entry', 'exit')),
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  session_id INTEGER REFERENCES parking_sessions(id) ON DELETE SET NULL,
  location_id INTEGER NOT NULL REFERENCES parking_locations(id) ON DELETE CASCADE,
  slot_id INTEGER NOT NULL REFERENCES parking_slots(id) ON DELETE CASCADE,
  verified_by_profile_id INTEGER REFERENCES profiles(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL,
  issued_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS qr_gate_events_booking_idx
  ON qr_gate_events (booking_id);

CREATE INDEX IF NOT EXISTS qr_gate_events_location_time_idx
  ON qr_gate_events (location_id, verified_at DESC);

COMMIT;
