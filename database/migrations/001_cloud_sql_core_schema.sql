-- ==============================================================================
-- SLOTIX AI – CLOUD SQL (POSTGRESQL) CORE 15-TABLE SCHEMA
-- Matches src/db/schema.ts (Drizzle ORM) 1:1.
-- Non-destructive and idempotent (uses CREATE TABLE IF NOT EXISTS).
-- Apply 001 before database/migrations/002_phase7_security_and_payments.sql
-- when provisioning a brand-new Cloud SQL PostgreSQL database.
-- ==============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.profiles (
  id SERIAL PRIMARY KEY,
  uid TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  phone TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'normal_user',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS profiles_role_idx ON public.profiles (role);

CREATE TABLE IF NOT EXISTS public.parking_locations (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  hourly_rate_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  opening_hours TEXT NOT NULL DEFAULT '24/7',
  is_open_247 BOOLEAN NOT NULL DEFAULT true,
  status TEXT NOT NULL DEFAULT 'active',
  supported_vehicle_types TEXT NOT NULL DEFAULT '["car","suv","motorcycle"]',
  description TEXT DEFAULT '',
  is_demo_data BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS parking_locations_status_idx ON public.parking_locations (status);
CREATE INDEX IF NOT EXISTS parking_locations_coords_idx ON public.parking_locations (latitude, longitude);

CREATE TABLE IF NOT EXISTS public.manager_location_assignments (
  id SERIAL PRIMARY KEY,
  manager_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
  active BOOLEAN NOT NULL DEFAULT true,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS manager_location_unique_idx
  ON public.manager_location_assignments (manager_profile_id, location_id);

CREATE TABLE IF NOT EXISTS public.parking_zones (
  id SERIAL PRIMARY KEY,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  floor TEXT NOT NULL DEFAULT 'Level 1',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS parking_zones_location_idx ON public.parking_zones (location_id);

CREATE TABLE IF NOT EXISTS public.parking_slots (
  id SERIAL PRIMARY KEY,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
  zone_id INTEGER NOT NULL REFERENCES public.parking_zones(id) ON DELETE CASCADE,
  slot_code TEXT NOT NULL,
  vehicle_type TEXT NOT NULL DEFAULT 'car',
  operational_status TEXT NOT NULL DEFAULT 'available',
  override_reason TEXT DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS parking_slots_location_code_idx
  ON public.parking_slots (location_id, slot_code);
CREATE INDEX IF NOT EXISTS parking_slots_location_status_idx
  ON public.parking_slots (location_id, operational_status);

CREATE TABLE IF NOT EXISTS public.vehicles (
  id SERIAL PRIMARY KEY,
  owner_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  plate_number TEXT NOT NULL,
  vehicle_type TEXT NOT NULL DEFAULT 'car',
  make TEXT NOT NULL,
  model TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT 'Silver',
  is_default BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS vehicles_owner_idx ON public.vehicles (owner_profile_id);
CREATE UNIQUE INDEX IF NOT EXISTS vehicles_owner_plate_idx
  ON public.vehicles (owner_profile_id, plate_number);

CREATE TABLE IF NOT EXISTS public.bookings (
  id SERIAL PRIMARY KEY,
  booking_ref TEXT NOT NULL UNIQUE,
  user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  vehicle_id INTEGER NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE RESTRICT,
  slot_id INTEGER NOT NULL REFERENCES public.parking_slots(id) ON DELETE RESTRICT,
  booking_type TEXT NOT NULL DEFAULT 'instant',
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ NOT NULL,
  total_amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'pending_payment',
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  cancellation_reason TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS bookings_user_idx ON public.bookings (user_profile_id);
CREATE INDEX IF NOT EXISTS bookings_slot_window_idx ON public.bookings (slot_id, start_time, end_time);
CREATE INDEX IF NOT EXISTS bookings_location_idx ON public.bookings (location_id);

CREATE TABLE IF NOT EXISTS public.parking_sessions (
  id SERIAL PRIMARY KEY,
  booking_id INTEGER NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE CASCADE,
  user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  vehicle_id INTEGER NOT NULL REFERENCES public.vehicles(id) ON DELETE RESTRICT,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE RESTRICT,
  slot_id INTEGER NOT NULL REFERENCES public.parking_slots(id) ON DELETE RESTRICT,
  entry_time TIMESTAMPTZ NOT NULL,
  expected_exit_time TIMESTAMPTZ NOT NULL,
  exit_time TIMESTAMPTZ,
  extended_minutes INTEGER NOT NULL DEFAULT 0,
  additional_charge_cents INTEGER NOT NULL DEFAULT 0,
  final_charge_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  entry_method TEXT NOT NULL DEFAULT 'qr_pass',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS parking_sessions_user_idx ON public.parking_sessions (user_profile_id);
CREATE INDEX IF NOT EXISTS parking_sessions_location_idx ON public.parking_sessions (location_id);

CREATE TABLE IF NOT EXISTS public.payments (
  id SERIAL PRIMARY KEY,
  booking_id INTEGER NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  session_id INTEGER REFERENCES public.parking_sessions(id) ON DELETE SET NULL,
  user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE RESTRICT,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  provider TEXT NOT NULL DEFAULT 'slotix_hosted_checkout',
  provider_reference TEXT NOT NULL UNIQUE,
  payment_method_label TEXT NOT NULL DEFAULT 'Hosted Tokenized Checkout',
  status TEXT NOT NULL DEFAULT 'pending',
  verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payments_user_idx ON public.payments (user_profile_id);
CREATE INDEX IF NOT EXISTS payments_location_idx ON public.payments (location_id);

CREATE TABLE IF NOT EXISTS public.support_reports (
  id SERIAL PRIMARY KEY,
  report_ref TEXT NOT NULL UNIQUE,
  user_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  location_id INTEGER REFERENCES public.parking_locations(id) ON DELETE SET NULL,
  booking_id INTEGER REFERENCES public.bookings(id) ON DELETE SET NULL,
  category TEXT NOT NULL DEFAULT 'booking_issue',
  priority TEXT NOT NULL DEFAULT 'medium',
  subject TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  resolution_notes TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS support_reports_user_idx ON public.support_reports (user_profile_id);

CREATE TABLE IF NOT EXISTS public.cameras (
  id SERIAL PRIMARY KEY,
  source_camera_id TEXT NOT NULL UNIQUE,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
  zone_id INTEGER REFERENCES public.parking_zones(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'ONVIF',
  status TEXT NOT NULL DEFAULT 'unconfigured',
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cameras_location_idx ON public.cameras (location_id);

CREATE TABLE IF NOT EXISTS public.cctv_events (
  id SERIAL PRIMARY KEY,
  source_system TEXT NOT NULL DEFAULT 'opennvr-test-adapter',
  source_camera_id TEXT NOT NULL,
  location_id INTEGER NOT NULL REFERENCES public.parking_locations(id) ON DELETE CASCADE,
  source_event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  event_timestamp TIMESTAMPTZ NOT NULL,
  confidence DOUBLE PRECISION NOT NULL,
  plate_text TEXT DEFAULT '',
  matched_booking_ref TEXT DEFAULT '',
  review_status TEXT NOT NULL DEFAULT 'pending',
  reviewed_by_profile_id INTEGER REFERENCES public.profiles(id) ON DELETE SET NULL,
  review_notes TEXT DEFAULT '',
  evidence_reference TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS cctv_events_location_idx ON public.cctv_events (location_id);
CREATE INDEX IF NOT EXISTS cctv_events_review_idx ON public.cctv_events (review_status);

CREATE TABLE IF NOT EXISTS public.operational_reports (
  id SERIAL PRIMARY KEY,
  location_id INTEGER REFERENCES public.parking_locations(id) ON DELETE CASCADE,
  created_by_profile_id INTEGER NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  report_type TEXT NOT NULL DEFAULT 'shift_handover',
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS operational_reports_location_idx ON public.operational_reports (location_id);

CREATE TABLE IF NOT EXISTS public.system_settings (
  id SERIAL PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  value TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'security',
  description TEXT NOT NULL DEFAULT '',
  updated_by_profile_id INTEGER REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id SERIAL PRIMARY KEY,
  actor_profile_id INTEGER REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_email TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx ON public.audit_logs (created_at);

COMMIT;
