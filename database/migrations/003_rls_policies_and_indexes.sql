-- ==============================================================================
-- SLOTIX AI — 003 ROW LEVEL SECURITY + PERFORMANCE INDEXES
--
-- NON-DESTRUCTIVE. Safe to re-run. Does NOT drop tables, columns or rows.
-- Run manually in the Supabase SQL editor after 001 and 002 (and after the
-- application has started once, which creates the additive operational tables).
--
-- IMPORTANT
--   The Slotix backend connects with a Postgres (service/pooler) role, which
--   bypasses RLS. These policies protect data from the `anon` and `authenticated`
--   Supabase client keys only. Never ship the service-role key to a browser.
--
--   Rollback: run the statements in 003_rollback_rls.sql (or
--   ALTER TABLE <name> DISABLE ROW LEVEL SECURITY; and DROP POLICY ...).
-- ==============================================================================

BEGIN;

-- ------------------------------------------------------------------------------
-- Helper functions (SECURITY DEFINER, fixed search_path)
-- ------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.slotix_current_profile_id()
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT id FROM public.profiles WHERE uid = auth.uid()::text LIMIT 1
$$;

CREATE OR REPLACE FUNCTION public.slotix_is_admin()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE uid = auth.uid()::text AND role = 'admin' AND status = 'active'
  )
$$;

CREATE OR REPLACE FUNCTION public.slotix_is_manager()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE uid = auth.uid()::text AND role = 'parking_manager' AND status = 'active'
  )
$$;

CREATE OR REPLACE FUNCTION public.slotix_manages_location(target_location_id integer)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.manager_location_assignments mla
    JOIN public.profiles p ON p.id = mla.manager_profile_id
    WHERE p.uid = auth.uid()::text
      AND p.role = 'parking_manager'
      AND p.status = 'active'
      AND mla.location_id = target_location_id
      AND mla.active = true
  )
$$;

REVOKE ALL ON FUNCTION public.slotix_current_profile_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.slotix_is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.slotix_is_manager() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.slotix_manages_location(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.slotix_current_profile_id() TO authenticated;
GRANT EXECUTE ON FUNCTION public.slotix_is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.slotix_is_manager() TO authenticated;
GRANT EXECUTE ON FUNCTION public.slotix_manages_location(integer) TO authenticated;

-- ------------------------------------------------------------------------------
-- Profiles: a user reads/updates only their own row; admins manage all.
-- ------------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_profiles_self_select ON public.profiles;
CREATE POLICY slotix_profiles_self_select ON public.profiles
  FOR SELECT TO authenticated
  USING (uid = auth.uid()::text OR public.slotix_is_admin());

DROP POLICY IF EXISTS slotix_profiles_self_update ON public.profiles;
CREATE POLICY slotix_profiles_self_update ON public.profiles
  FOR UPDATE TO authenticated
  USING (uid = auth.uid()::text OR public.slotix_is_admin())
  WITH CHECK (uid = auth.uid()::text OR public.slotix_is_admin());

DROP POLICY IF EXISTS slotix_profiles_admin_insert ON public.profiles;
CREATE POLICY slotix_profiles_admin_insert ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (public.slotix_is_admin());

-- Role escalation guard: only admins may change role/status columns.
CREATE OR REPLACE FUNCTION public.slotix_protect_profile_privileges()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.slotix_is_admin() THEN
    IF NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Only administrators may change role or status';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS slotix_profiles_protect_privileges ON public.profiles;
CREATE TRIGGER slotix_profiles_protect_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.slotix_protect_profile_privileges();

-- ------------------------------------------------------------------------------
-- Public catalogue tables: readable authenticated, writable by admins.
-- ------------------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['parking_locations', 'parking_zones', 'parking_slots', 'parking_categories']
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS slotix_%s_read ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY slotix_%s_read ON public.%I FOR SELECT TO authenticated USING (true)', t, t
    );
    EXECUTE format('DROP POLICY IF EXISTS slotix_%s_admin_write ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY slotix_%s_admin_write ON public.%I FOR ALL TO authenticated USING (public.slotix_is_admin()) WITH CHECK (public.slotix_is_admin())',
      t, t
    );
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- Vehicles / bookings / sessions / payments: owner-or-admin, managers scoped.
-- ------------------------------------------------------------------------------

ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_vehicles_access ON public.vehicles;
CREATE POLICY slotix_vehicles_access ON public.vehicles
  FOR ALL TO authenticated
  USING (owner_profile_id = public.slotix_current_profile_id() OR public.slotix_is_admin())
  WITH CHECK (owner_profile_id = public.slotix_current_profile_id() OR public.slotix_is_admin());

ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_bookings_access ON public.bookings;
CREATE POLICY slotix_bookings_access ON public.bookings
  FOR SELECT TO authenticated
  USING (
    user_profile_id = public.slotix_current_profile_id()
    OR public.slotix_is_admin()
    OR (public.slotix_is_manager() AND public.slotix_manages_location(location_id))
  );

DROP POLICY IF EXISTS slotix_bookings_owner_write ON public.bookings;
CREATE POLICY slotix_bookings_owner_write ON public.bookings
  FOR INSERT TO authenticated
  WITH CHECK (user_profile_id = public.slotix_current_profile_id() OR public.slotix_is_admin());

ALTER TABLE public.parking_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_sessions_access ON public.parking_sessions;
CREATE POLICY slotix_sessions_access ON public.parking_sessions
  FOR SELECT TO authenticated
  USING (
    user_profile_id = public.slotix_current_profile_id()
    OR public.slotix_is_admin()
    OR (public.slotix_is_manager() AND public.slotix_manages_location(location_id))
  );

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_payments_access ON public.payments;
CREATE POLICY slotix_payments_access ON public.payments
  FOR SELECT TO authenticated
  USING (
    public.slotix_is_admin()
    OR EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.id = payments.booking_id
        AND (
          b.user_profile_id = public.slotix_current_profile_id()
          OR (public.slotix_is_manager() AND public.slotix_manages_location(b.location_id))
        )
    )
  );

DO $$
BEGIN
  IF to_regclass('public.feedback') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.feedback ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS slotix_feedback_owner ON public.feedback';
    EXECUTE 'CREATE POLICY slotix_feedback_owner ON public.feedback FOR ALL TO authenticated USING (user_profile_id = public.slotix_current_profile_id() OR public.slotix_is_admin()) WITH CHECK (user_profile_id = public.slotix_current_profile_id() OR public.slotix_is_admin())';
  END IF;

  IF to_regclass('public.support_reports') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.support_reports ENABLE ROW LEVEL SECURITY';
    EXECUTE 'DROP POLICY IF EXISTS slotix_support_reports_owner ON public.support_reports';
    EXECUTE 'CREATE POLICY slotix_support_reports_owner ON public.support_reports FOR ALL TO authenticated USING (user_profile_id = public.slotix_current_profile_id() OR public.slotix_is_admin()) WITH CHECK (user_profile_id = public.slotix_current_profile_id() OR public.slotix_is_admin())';
  END IF;
END $$;

-- ------------------------------------------------------------------------------
-- Manager assignments: managers see their own assignments, admins all.
-- ------------------------------------------------------------------------------

ALTER TABLE public.manager_location_assignments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_assignments_access ON public.manager_location_assignments;
CREATE POLICY slotix_assignments_access ON public.manager_location_assignments
  FOR SELECT TO authenticated
  USING (
    public.slotix_is_admin()
    OR manager_profile_id = public.slotix_current_profile_id()
  );

-- ------------------------------------------------------------------------------
-- Cameras & ANPR events: managers only for assigned facilities, admins all.
-- ------------------------------------------------------------------------------

ALTER TABLE public.cameras ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_cameras_access ON public.cameras;
CREATE POLICY slotix_cameras_access ON public.cameras
  FOR ALL TO authenticated
  USING (
    public.slotix_is_admin()
    OR (public.slotix_is_manager() AND public.slotix_manages_location(location_id))
  )
  WITH CHECK (
    public.slotix_is_admin()
    OR (public.slotix_is_manager() AND public.slotix_manages_location(location_id))
  );

ALTER TABLE public.cctv_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS slotix_cctv_events_access ON public.cctv_events;
CREATE POLICY slotix_cctv_events_access ON public.cctv_events
  FOR SELECT TO authenticated
  USING (
    public.slotix_is_admin()
    OR (public.slotix_is_manager() AND public.slotix_manages_location(location_id))
  );

-- ------------------------------------------------------------------------------
-- Security-sensitive tables: admin read only via authenticated client.
-- ------------------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_logs', 'system_settings', 'backup_records', 'notifications']
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS slotix_%s_admin ON public.%I', t, t);
    EXECUTE format(
      'CREATE POLICY slotix_%s_admin ON public.%I FOR SELECT TO authenticated USING (public.slotix_is_admin() OR (''%s'' = ''notifications'' AND recipient_profile_id = public.slotix_current_profile_id()))',
      t, t, t
    );
  END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- Performance indexes (idempotent, additive)
-- ------------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS bookings_user_created_idx
  ON public.bookings (user_profile_id, created_at DESC);
CREATE INDEX IF NOT EXISTS bookings_location_status_idx
  ON public.bookings (location_id, status, start_time);
CREATE INDEX IF NOT EXISTS parking_sessions_status_location_idx
  ON public.parking_sessions (status, location_id);
CREATE INDEX IF NOT EXISTS parking_sessions_expected_exit_idx
  ON public.parking_sessions (expected_exit_time) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS payments_booking_status_idx
  ON public.payments (booking_id, status);
CREATE INDEX IF NOT EXISTS cctv_events_location_time_idx
  ON public.cctv_events (location_id, event_timestamp DESC);
CREATE INDEX IF NOT EXISTS cctv_events_plate_idx
  ON public.cctv_events (plate_text);
CREATE INDEX IF NOT EXISTS cctv_events_pending_review_idx
  ON public.cctv_events (review_status) WHERE review_status = 'pending';
CREATE INDEX IF NOT EXISTS cameras_location_enabled_idx
  ON public.cameras (location_id, enabled);
CREATE INDEX IF NOT EXISTS audit_logs_created_idx
  ON public.audit_logs (created_at DESC);

COMMIT;
