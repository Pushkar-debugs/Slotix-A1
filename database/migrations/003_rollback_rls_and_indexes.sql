-- ==============================================================================
-- SLOTIX AI — ROLLBACK FOR 003_rls_policies_and_indexes.sql
-- Re-opens the tables to the Supabase client keys (original state) and drops the
-- added indexes. No data is deleted.
-- ==============================================================================

BEGIN;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles','parking_locations','parking_zones','parking_slots','parking_categories',
    'vehicles','bookings','parking_sessions','payments','feedback','support_reports',
    'manager_location_assignments','cameras','cctv_events','audit_logs','system_settings',
    'backup_records','notifications'
  ]
  LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS slotix_profiles_protect_privileges ON public.profiles;
DROP FUNCTION IF EXISTS public.slotix_protect_profile_privileges();

DROP INDEX IF EXISTS public.bookings_user_created_idx;
DROP INDEX IF EXISTS public.bookings_location_status_idx;
DROP INDEX IF EXISTS public.parking_sessions_status_location_idx;
DROP INDEX IF EXISTS public.parking_sessions_expected_exit_idx;
DROP INDEX IF EXISTS public.payments_booking_status_idx;
DROP INDEX IF EXISTS public.cctv_events_location_time_idx;
DROP INDEX IF EXISTS public.cctv_events_plate_idx;
DROP INDEX IF EXISTS public.cctv_events_pending_review_idx;
DROP INDEX IF EXISTS public.cameras_location_enabled_idx;
DROP INDEX IF EXISTS public.audit_logs_created_idx;

DROP FUNCTION IF EXISTS public.slotix_manages_location(integer);
DROP FUNCTION IF EXISTS public.slotix_is_manager();
DROP FUNCTION IF EXISTS public.slotix_is_admin();
DROP FUNCTION IF EXISTS public.slotix_current_profile_id();

COMMIT;
