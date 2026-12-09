import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { ShieldCheck } from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DemoSimulationProvider } from './context/DemoSimulationContext';
import { ToastProvider, useToast } from './components/Toast';
import { AuthModal } from './components/AuthModal';
import { AppShell, ShellNavId } from './components/AppShell';
import { ActionButton, SurfaceCard } from './components/ui/SlotixUI';
import { ParkingDiscoveryView } from './features/maps/ParkingDiscoveryView';
import { ParkingBookingDashboard } from './features/bookings/ParkingBookingDashboard';
import { UserSection, UserWorkspace } from './features/user/UserWorkspace';
import { ManagerSection, ManagerWorkspace } from './features/manager/ManagerWorkspace';
import { AdminSection, AdminWorkspace } from './features/admin/AdminWorkspace';
import { AppRole, ParkingLocation } from './types/slotix';

const HASH_TO_NAV: Record<string, ShellNavId> = {
  '#book': 'book_parking',
  '#discover': 'discover',
  '#my-parking': 'my_parking',
  '#reservations': 'reservations',
  '#vehicles': 'vehicles',
  '#payments': 'payments',
  '#profile': 'profile',
  '#manager': 'manager',
  '#manager-slots': 'manager_slots',
  '#manager-bookings': 'manager_bookings',
  '#manager-cctv': 'manager_cctv',
  '#manager-finance': 'manager_finance',
  '#manager-reports': 'manager_reports',
  '#manager-overstay': 'manager_overstay',
  '#manager-conflicts': 'manager_conflicts',
  '#manager-requests': 'manager_requests',
  '#admin': 'admin_management',
  '#admin-users': 'admin_users',
  '#admin-managers': 'admin_managers',
  '#admin-infrastructure': 'admin_infrastructure',
  '#admin-finance': 'admin_finance',
  '#settings': 'admin_settings',
  '#admin-support': 'admin_support',
  '#admin-categories': 'admin_categories',
  '#admin-system': 'admin_system',
};

const NAV_TO_HASH: Record<ShellNavId, string> = {
  book_parking: '#book',
  discover: '#discover',
  my_parking: '#my-parking',
  reservations: '#reservations',
  vehicles: '#vehicles',
  payments: '#payments',
  profile: '#profile',
  manager: '#manager',
  manager_slots: '#manager-slots',
  manager_bookings: '#manager-bookings',
  manager_cctv: '#manager-cctv',
  manager_finance: '#manager-finance',
  manager_reports: '#manager-reports',
  manager_overstay: '#manager-overstay',
  manager_conflicts: '#manager-conflicts',
  manager_requests: '#manager-requests',
  admin_management: '#admin',
  admin_users: '#admin-users',
  admin_managers: '#admin-managers',
  admin_infrastructure: '#admin-infrastructure',
  admin_finance: '#admin-finance',
  admin_settings: '#settings',
  admin_support: '#admin-support',
  admin_categories: '#admin-categories',
  admin_system: '#admin-system',
};

const USER_NAV_TO_SECTION: Partial<Record<ShellNavId, UserSection>> = {
  my_parking: 'overview',
  reservations: 'bookings',
  vehicles: 'vehicles',
  payments: 'payments',
  profile: 'profile_support',
};

const MANAGER_NAV_TO_SECTION: Partial<Record<ShellNavId, ManagerSection>> = {
  manager: 'dashboard',
  manager_slots: 'slots',
  manager_bookings: 'bookings',
  manager_cctv: 'cctv',
  manager_finance: 'finance',
  manager_reports: 'reports',
  manager_overstay: 'overstay',
  manager_conflicts: 'conflicts',
  manager_requests: 'requests',
};

/** Reverse maps: dashboard quick actions jump to the owning workspace section. */
const USER_SECTION_TO_NAV: Record<UserSection, ShellNavId> = {
  overview: 'my_parking',
  bookings: 'reservations',
  vehicles: 'vehicles',
  payments: 'payments',
  profile_support: 'profile',
};

const MANAGER_SECTION_TO_NAV: Record<ManagerSection, ShellNavId> = {
  dashboard: 'manager',
  slots: 'manager_slots',
  bookings: 'manager_bookings',
  cctv: 'manager_cctv',
  finance: 'manager_finance',
  reports: 'manager_reports',
  overstay: 'manager_overstay',
  conflicts: 'manager_conflicts',
  requests: 'manager_requests',
};

const ADMIN_SECTION_TO_NAV: Record<AdminSection, ShellNavId> = {
  dashboard: 'admin_management',
  users: 'admin_users',
  managers: 'admin_managers',
  infrastructure: 'admin_infrastructure',
  finance: 'admin_finance',
  security: 'admin_settings',
  support: 'admin_support',
  categories: 'admin_categories',
  system: 'admin_system',
};

const ADMIN_NAV_TO_SECTION: Partial<Record<ShellNavId, AdminSection>> = {
  admin_management: 'dashboard',
  admin_users: 'users',
  admin_managers: 'managers',
  admin_infrastructure: 'infrastructure',
  admin_finance: 'finance',
  admin_settings: 'security',
  admin_support: 'support',
  admin_categories: 'categories',
  admin_system: 'system',
};

/** Landing workspace for a signed-in role: dashboard first, never the sign-in page. */
function roleHomeNav(role: AppRole): ShellNavId {
  if (role === 'admin') return 'admin_management';
  if (role === 'parking_manager') return 'manager';
  return 'my_parking';
}

function readInitialNavFromHash(): ShellNavId {
  if (typeof window === 'undefined') return 'book_parking';
  return HASH_TO_NAV[window.location.hash] || 'book_parking';
}

function SlotixShell() {
  const {
    profile,
    effectiveRole,
    loading,
    authError,
    logout,
    switchAdminRolePreview,
  } = useAuth();
  const { notify } = useToast();

  const [activeNav, setActiveNavState] = useState<ShellNavId>(readInitialNavFromHash);
  const [bookingLocationId, setBookingLocationId] = useState<number | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  const navigateTo = useCallback((nextNav: ShellNavId) => {
    setActiveNavState(nextNav);
    const targetHash = NAV_TO_HASH[nextNav];
    if (typeof window !== 'undefined' && window.location.hash !== targetHash) {
      window.history.pushState(null, '', targetHash);
    }
  }, []);

  // Support browser back/forward navigation cleanly (including returning to root empty hash)
  useEffect(() => {
    const syncFromHash = () => {
      const hash = window.location.hash;
      const mapped: ShellNavId | undefined = hash ? HASH_TO_NAV[hash] : 'book_parking';
      if (mapped) {
        setActiveNavState(mapped);
      }
    };
    window.addEventListener('hashchange', syncFromHash);
    window.addEventListener('popstate', syncFromHash);
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      window.removeEventListener('popstate', syncFromHash);
    };
  }, []);

  // Listen to global Google Maps quota events (Tier 1 & Tier 2)
  useEffect(() => {
    const handler = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handler);
    return () => window.removeEventListener('gmp-quota-exceeded', handler);
  }, []);

  const activeUserSection = USER_NAV_TO_SECTION[activeNav];
  const activeManagerSection = MANAGER_NAV_TO_SECTION[activeNav];
  const activeAdminSection = ADMIN_NAV_TO_SECTION[activeNav];

  const isUserNav = Boolean(activeUserSection);
  const isManagerNav = Boolean(activeManagerSection);
  const isAdminNav = Boolean(activeAdminSection);

  // A full admin session can open the manager workspace without switching role,
  // so the admin console on the left stays unlocked. The header's role-preview
  // select still narrows the session deliberately when an admin wants that.
  const canViewManagerWorkspace =
    effectiveRole === 'parking_manager' ||
    (effectiveRole === 'admin' && profile?.role === 'admin');

  // Enforce strict role routing boundaries once initial auth session check finishes
  useEffect(() => {
    if (loading) return;
    if (isAdminNav && effectiveRole !== 'admin') {
      navigateTo(roleHomeNav(effectiveRole));
    } else if (isManagerNav && !canViewManagerWorkspace) {
      navigateTo(roleHomeNav(effectiveRole));
    } else if (isUserNav && !profile) {
      navigateTo('book_parking');
    }
  }, [
    isAdminNav,
    isManagerNav,
    isUserNav,
    canViewManagerWorkspace,
    effectiveRole,
    profile,
    loading,
    navigateTo,
  ]);

  // A freshly signed-in user lands on their workspace dashboard. An explicit
  // deep link into a workspace page (for example #manager-cctv) is left alone.
  const landedProfileIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!profile) {
      landedProfileIdRef.current = null;
      return;
    }
    if (landedProfileIdRef.current === profile.id) return;
    landedProfileIdRef.current = profile.id;
    if (activeNav === 'book_parking' || activeNav === 'discover') {
      navigateTo(roleHomeNav(effectiveRole));
    }
  }, [profile, loading, effectiveRole, activeNav, navigateTo]);

  const handleOpenBookingForLocation = (loc: ParkingLocation) => {
    setBookingLocationId(loc.id);
    navigateTo('book_parking');
  };

  const handleRoleViewChange = async (nextRole: AppRole) => {
    const ok = await switchAdminRolePreview(nextRole);
    if (!ok) {
      notify('Unable to switch workspace role view.', 'error');
      return;
    }
    if (nextRole === 'admin') navigateTo('admin_management');
    else if (nextRole === 'parking_manager') navigateTo('manager');
    else navigateTo('my_parking');
    notify(`Switched workspace view to ${nextRole.replace('_', ' ')}.`, 'info');
  };

  const handleLogout = async () => {
    await logout();
    setBookingLocationId(null);
    setRefreshTrigger((n) => n + 1);
    navigateTo('book_parking');
    notify('Signed out cleanly.', 'info');
  };

  // The app is sign-in first: nothing but the auth screen is reachable without a session.
  if (loading) {
    return (
      <div className="min-h-screen bg-[#0B1215] flex items-center justify-center p-6">
        <SurfaceCard className="max-w-sm w-full p-6 text-center space-y-2">
          <ShieldCheck className="w-7 h-7 text-[#1CD4C6] mx-auto animate-pulse" />
          <h2 className="text-sm font-bold text-[#F2F6F8]">Verifying Session</h2>
          <p className="text-xs text-[#8B9BA3]">Restoring your signed-in session...</p>
        </SurfaceCard>
      </div>
    );
  }

  if (!profile) {
    return (
      <div className="relative isolate min-h-screen overflow-hidden bg-[#0B1215]">
        <div className="slotix-aurora" aria-hidden="true" />
        {authError && (
          <div className="fixed inset-x-0 top-0 z-[60] bg-rose-500/10 border-b border-rose-500/35 px-4 py-2 text-xs text-rose-200 text-center">
            {authError}
          </div>
        )}
        <AuthModal standalone onClose={() => undefined} />
      </div>
    );
  }

  // Keep workspace mounted across internal sub-navigation to avoid re-fetching data on tab switch
  const workspaceViewKey = isUserNav
    ? 'user_workspace'
    : isManagerNav
      ? 'manager_workspace'
      : isAdminNav
        ? 'admin_workspace'
        : activeNav;

  return (
    <AppShell
      activeNav={activeNav}
      onSelectNav={navigateTo}
      profile={profile}
      effectiveRole={effectiveRole}
      authLoading={loading}
      authError={!authModalOpen ? authError : null}
      mapsQuotaExceeded={mapsQuotaExceeded}
      onOpenAuthModal={() => setAuthModalOpen(true)}
      onLogout={() => void handleLogout()}
      onSwitchAdminRole={(nextRole) => void handleRoleViewChange(nextRole)}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={workspaceViewKey}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
          className="flex-1 min-w-0 min-h-0 flex flex-col"
        >
          {activeNav === 'book_parking' && (
            <ParkingBookingDashboard
              initialLocationId={bookingLocationId}
              refreshTrigger={refreshTrigger}
              onBackToMap={() => navigateTo('discover')}
              onBookingCompleted={() => setRefreshTrigger((n) => n + 1)}
              onRequestAuth={() => setAuthModalOpen(true)}
            />
          )}

          {activeNav === 'discover' && (
            <ParkingDiscoveryView
              onBookLocation={handleOpenBookingForLocation}
              refreshTrigger={refreshTrigger}
            />
          )}

          {loading && (isUserNav || isManagerNav || isAdminNav) ? (
            <div className="flex-1 flex items-center justify-center p-6 sm:p-8">
              <SurfaceCard className="max-w-md p-6 text-center space-y-2">
                <ShieldCheck className="w-7 h-7 text-[#1CD4C6] mx-auto animate-pulse" />
                <h2 className="text-sm font-bold text-[#F2F6F8]">Verifying Session</h2>
                <p className="text-xs text-[#8B9BA3]">
                  Confirming your authentication and workspace permissions...
                </p>
              </SurfaceCard>
            </div>
          ) : (
            <>
              {activeUserSection && profile && (
                <UserWorkspace
                  activeSection={activeUserSection}
                  onOpenDiscovery={() => navigateTo('discover')}
                  onDataMutated={() => setRefreshTrigger((n) => n + 1)}
                  onSelectSection={(nextSection) => navigateTo(USER_SECTION_TO_NAV[nextSection])}
                />
              )}

              {activeManagerSection && canViewManagerWorkspace && (
                <ManagerWorkspace
                  activeSection={activeManagerSection}
                  onDataMutated={() => setRefreshTrigger((n) => n + 1)}
                  onSelectSection={(nextSection) => navigateTo(MANAGER_SECTION_TO_NAV[nextSection])}
                />
              )}

              {activeAdminSection && effectiveRole === 'admin' && (
                <AdminWorkspace
                  activeSection={activeAdminSection}
                  onDataMutated={() => setRefreshTrigger((n) => n + 1)}
                  onSelectSection={(nextSection) => navigateTo(ADMIN_SECTION_TO_NAV[nextSection])}
                />
              )}

              {/* Role Access Restricted Fallback */}
              {((isAdminNav && effectiveRole !== 'admin') ||
                (isManagerNav && !canViewManagerWorkspace)) && (
                <div className="flex-1 flex items-center justify-center p-6 sm:p-8">
                  <SurfaceCard className="max-w-md p-6 text-center space-y-3">
                    <ShieldCheck className="w-8 h-8 text-rose-400 mx-auto" />
                    <h2 className="text-base font-bold text-[#F2F6F8]">Role Access Restricted</h2>
                    <p className="text-xs text-[#8B9BA3]">
                      Your current account role does not have permission to view this dashboard.
                    </p>
                    <ActionButton variant="primary" onClick={() => navigateTo('discover')}>
                      Return to Map Discovery
                    </ActionButton>
                  </SurfaceCard>
                </div>
              )}
            </>
          )}
        </motion.div>
      </AnimatePresence>

      {/* On-demand Authentication Modal */}
      <AnimatePresence>
        {authModalOpen && <AuthModal onClose={() => setAuthModalOpen(false)} />}
      </AnimatePresence>
    </AppShell>
  );
}

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <ToastProvider>
        <DemoSimulationProvider>
          <AuthProvider>
            <SlotixShell />
          </AuthProvider>
        </DemoSimulationProvider>
      </ToastProvider>
    </MotionConfig>
  );
}
