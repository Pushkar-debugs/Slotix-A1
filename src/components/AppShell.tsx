import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  BarChart3,
  Building2,
  CalendarClock,
  Camera,
  Car,
  CarFront,
  ChevronDown,
  ChevronLeft,
  CreditCard,
  DatabaseBackup,
  GitMerge,
  Grid3X3,
  HelpCircle,
  LifeBuoy,
  LayoutDashboard,
  Lock,
  LogIn,
  LogOut,
  MapPin,
  Menu,
  Search,
  ShieldCheck,
  Sliders,
  Tag,
  Timer,
  UserCircle2,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { AppRole, UserProfile } from '../types/slotix';
import { SlotixLogo } from './ui/SlotixUI';
import { useToast } from './Toast';
import { CommandPalette, PaletteDestination } from './CommandPalette';
import { useDemoSimulation } from '../context/DemoSimulationContext';

export type ShellNavId =
  | 'book_parking'
  | 'discover'
  // Customer Workspace ("My Parking" expandable group)
  | 'my_parking'
  | 'reservations'
  | 'vehicles'
  | 'payments'
  | 'profile'
  // Manager Console ("Manager Ops" expandable group)
  | 'manager'
  | 'manager_slots'
  | 'manager_bookings'
  | 'manager_cctv'
  | 'manager_finance'
  | 'manager_reports'
  | 'manager_overstay'
  | 'manager_conflicts'
  | 'manager_requests'
  // Platform Administration ("Admin Console" expandable group)
  | 'admin_management'
  | 'admin_users'
  | 'admin_managers'
  | 'admin_infrastructure'
  | 'admin_finance'
  | 'admin_settings'
  | 'admin_support'
  | 'admin_categories'
  | 'admin_system';

type NavGroupId = 'customer' | 'manager' | 'admin';

/** Keeps product acronyms up and the rest of a label in sentence case. */
const LABEL_ACRONYMS = new Set(['AI', 'ANPR', 'CCTV', 'RTSP', 'QR', 'FPS', 'ID']);

function toSentenceCase(label: string): string {
  return label
    .split(' ')
    .map((word, index) => {
      const bare = word.replace(/[^A-Za-z]/g, '');
      if (bare.length > 1 && LABEL_ACRONYMS.has(bare.toUpperCase())) return word;
      if (index === 0 && bare.length > 1) {
        return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
      }
      if (index === 0) return word;
      return word.toLowerCase();
    })
    .join(' ');
}

function formatClock(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString('en-IN', { hour12: false });
}

/**
 * A destination is shown to everyone; `lock` explains what would unlock it.
 * Server RBAC is unchanged — a locked entry never sends a request until the
 * account signs in or switches into the workspace it belongs to.
 */
type ItemLock = 'auth' | 'manager' | 'admin' | null;

const LOCK_HINTS: Record<Exclude<ItemLock, null>, string> = {
  auth: 'Sign in to open this workspace',
  manager: 'Manager workspace — sign in with a manager account, or switch to the Manager view',
  admin: 'Admin workspace — admin access required',
};

interface NavDestination {
  id: ShellNavId;
  label: string;
  shortLabel: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Optional cluster label rendered above the item (Operations, AI & Security…). */
  section?: string;
}

interface NavGroup {
  id: NavGroupId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  items: NavDestination[];
}

interface AppShellProps {
  activeNav: ShellNavId;
  onSelectNav: (nav: ShellNavId) => void;
  profile: UserProfile | null;
  effectiveRole: AppRole;
  authLoading: boolean;
  authError: string | null;
  mapsQuotaExceeded: boolean;
  onOpenAuthModal: () => void;
  onLogout: () => void;
  onSwitchAdminRole: (role: AppRole) => void;
  children: React.ReactNode;
}

export function AppShell({
  activeNav,
  onSelectNav,
  profile,
  effectiveRole,
  authLoading,
  authError,
  mapsQuotaExceeded,
  onOpenAuthModal,
  onLogout,
  onSwitchAdminRole,
  children,
}: AppShellProps) {
  // Auto-collapse sidebar on tablet (768px–1279px) and expand on desktop (1280px+)
  // A signed-out visitor sees every destination listed, so the rail must start
  // expanded (labels are what make the features discoverable).
  const [collapsed, setCollapsed] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1280 && Boolean(profile) : false
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { enabled: demoEnabled, toggle: toggleDemoSimulation } = useDemoSimulation();
  const { notify } = useToast();
  // Timestamp of the last successful telemetry poll, reported by the workspace.
  const [lastSync, setLastSync] = useState<number | null>(null);
  // A short border tint confirms a fresh poll without moving any layout.
  const [syncPulse, setSyncPulse] = useState(false);
  // Tooltip for a collapsed rail icon. Fixed positioned so the rail cannot clip it.
  const [railTooltip, setRailTooltip] = useState<{ id: ShellNavId; top: number } | null>(null);
  // The header border tightens once the content scrolls past 8px.
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handler = () => {
      setLastSync(Date.now());
      setSyncPulse(true);
    };
    window.addEventListener('slotix:telemetry-sync', handler);
    return () => window.removeEventListener('slotix:telemetry-sync', handler);
  }, []);

  useEffect(() => {
    if (!syncPulse) return;
    const timer = window.setTimeout(() => setSyncPulse(false), 900);
    return () => window.clearTimeout(timer);
  }, [syncPulse]);

  // <main> does not own scrolling, so listen in the capture phase and read the
  // scroll container that actually moved.
  useEffect(() => {
    const onScroll = (event: Event) => {
      const target = event.target;
      // Scrolling the rail or the drawer must not retune the header border.
      if (target instanceof HTMLElement && target.closest('aside')) return;
      const top = target instanceof HTMLElement ? target.scrollTop : window.scrollY;
      const next = top > 8;
      setScrolled((prev) => (prev === next ? prev : next));
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, true);
  }, []);

  // Ctrl+K / ⌘K opens the quick switcher from anywhere in the shell.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Track open state of expandable sidebar groups
  const [openGroups, setOpenGroups] = useState<Record<NavGroupId, boolean>>({
    customer: true,
    manager: true,
    admin: true,
  });

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth >= 1024 && window.innerWidth < 1280) {
        setCollapsed(true);
      } else if (window.innerWidth >= 1280) {
        setCollapsed(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  // Core always-available destinations
  const primaryItems: NavDestination[] = useMemo(
    () => [
      {
        id: 'book_parking',
        label: 'Book Parking',
        shortLabel: 'Book',
        title: 'Parking Booking Dashboard',
        icon: CarFront,
      },
      {
        id: 'discover',
        label: 'Discover Map',
        shortLabel: 'Map',
        title: 'Discover Parking',
        icon: MapPin,
      },
    ],
    []
  );

  // Expandable workspace navigation groups consolidated into the single primary sidebar
  const navGroups: NavGroup[] = useMemo(() => {
    const groups: NavGroup[] = [];

    {
      groups.push({
        id: 'customer',
        label: 'My Parking',
        icon: LayoutDashboard,
        items: [
          {
            id: 'my_parking',
            label: 'Dashboard & Sessions',
            shortLabel: 'Parking',
            title: 'My Parking · Dashboard & Sessions',
            icon: Timer,
          },
          {
            id: 'reservations',
            label: 'Bookings & History',
            shortLabel: 'Bookings',
            title: 'Reservations · Bookings & History',
            icon: CalendarClock,
          },
          {
            id: 'vehicles',
            label: 'Vehicles',
            shortLabel: 'Vehicles',
            title: 'My Parking · Vehicles',
            icon: Car,
          },
          {
            id: 'payments',
            label: 'Payments & Finance',
            shortLabel: 'Payments',
            title: 'My Parking · Payments & Finance',
            icon: CreditCard,
          },
          {
            id: 'profile',
            label: 'Profile & Support',
            shortLabel: 'Profile',
            title: 'Profile & Support',
            icon: UserCircle2,
          },
        ],
      });
    }

    {
      groups.push({
        id: 'manager',
        label: 'Manager Ops',
        icon: Building2,
        items: [
          {
            id: 'manager',
            label: 'Location Dashboard',
            shortLabel: 'Ops',
            title: 'Manager Ops · Location Dashboard',
            icon: LayoutDashboard,
            section: 'Operations',
          },
          {
            id: 'manager_slots',
            label: 'Slots & Operations',
            shortLabel: 'Slots',
            title: 'Manager Ops · Slots & Operations',
            icon: Grid3X3,
            section: 'Operations',
          },
          {
            id: 'manager_bookings',
            label: 'Bookings & Vehicles',
            shortLabel: 'Bookings',
            title: 'Manager Ops · Bookings & Vehicles',
            icon: CalendarClock,
            section: 'Operations',
          },
          {
            id: 'manager_cctv',
            label: 'AI & CCTV Monitoring',
            shortLabel: 'CCTV',
            title: 'Manager Ops · AI & CCTV Monitoring',
            icon: Camera,
            section: 'AI & Security',
          },
          {
            id: 'manager_overstay',
            label: 'Overstay Monitoring',
            shortLabel: 'Overstay',
            title: 'Manager Ops · Overstay Monitoring',
            icon: Timer,
            section: 'AI & Security',
          },
          {
            id: 'manager_conflicts',
            label: 'Occupancy & Conflicts',
            shortLabel: 'Conflicts',
            title: 'Manager Ops · Occupancy & Slot Conflicts',
            icon: GitMerge,
            section: 'AI & Security',
          },
          {
            id: 'manager_finance',
            label: 'Financial Operations',
            shortLabel: 'Finance',
            title: 'Manager Ops · Financial Operations',
            icon: CreditCard,
            section: 'Finance & Reports',
          },
          {
            id: 'manager_reports',
            label: 'Reports & Analytics',
            shortLabel: 'Reports',
            title: 'Manager Ops · Reports & Analytics',
            icon: BarChart3,
            section: 'Finance & Reports',
          },
          {
            id: 'manager_requests',
            label: 'Disputes & Requests',
            shortLabel: 'Requests',
            title: 'Manager Ops · Disputes & Requests',
            icon: LifeBuoy,
            section: 'Finance & Reports',
          },
        ],
      });
    }

    {
      groups.push({
        id: 'admin',
        label: 'Admin Console',
        icon: ShieldCheck,
        items: [
          {
            id: 'admin_management',
            label: 'Main Dashboard',
            shortLabel: 'Admin',
            title: 'Admin Console · Main Dashboard',
            icon: LayoutDashboard,
          },
          {
            id: 'admin_users',
            label: 'User Management',
            shortLabel: 'Users',
            title: 'Admin Console · User Management',
            icon: Users,
          },
          {
            id: 'admin_managers',
            label: 'Parking Managers',
            shortLabel: 'Managers',
            title: 'Admin Console · Parking Managers',
            icon: UserCog,
          },
          {
            id: 'admin_infrastructure',
            label: 'Parking Infrastructure',
            shortLabel: 'Facilities',
            title: 'Admin Console · Parking Infrastructure',
            icon: Building2,
          },
          {
            id: 'admin_finance',
            label: 'Financial Management',
            shortLabel: 'Finance',
            title: 'Admin Console · Financial Management',
            icon: CreditCard,
          },
          {
            id: 'admin_settings',
            label: 'Security & Audit Logs',
            shortLabel: 'Settings',
            title: 'Admin Console · Security & Audit Logs',
            icon: Sliders,
          },
          {
            id: 'admin_categories',
            label: 'Parking Configuration',
            shortLabel: 'Config',
            title: 'Admin Console · Parking Configuration',
            icon: Tag,
          },
          {
            id: 'admin_system',
            label: 'Notifications & Backups',
            shortLabel: 'System',
            title: 'Admin Console · Notifications & Backups',
            icon: DatabaseBackup,
          },
          {
            id: 'admin_support',
            label: 'Customer Reports',
            shortLabel: 'Support',
            title: 'Admin Console · Customer Reports',
            icon: HelpCircle,
          },
        ],
      });
    }

    return groups;
  }, []);

  // Auto-open the parent group whenever activeNav changes to one of its children
  useEffect(() => {
    const ownerGroup = navGroups.find((g) => g.items.some((item) => item.id === activeNav));
    if (ownerGroup) {
      setOpenGroups((prev) => (prev[ownerGroup.id] ? prev : { ...prev, [ownerGroup.id]: true }));
    }
  }, [activeNav, navGroups]);

  const allDestinations = useMemo(
    () => [...primaryItems, ...navGroups.flatMap((g) => g.items)],
    [primaryItems, navGroups]
  );

  const currentDest = allDestinations.find((d) => d.id === activeNav) || primaryItems[0];
  const activeGroupLabel =
    navGroups.find((group) => group.items.some((item) => item.id === activeNav))?.label ??
    'Parking';

  // Compact mobile bottom bar destinations (4 quick routes + Menu/Sign In)
  const mobileBarDestinations: NavDestination[] = useMemo(() => {
    const quick: NavDestination[] = [...primaryItems];
    if (profile) {
      const customerGroup = navGroups.find((g) => g.id === 'customer');
      if (customerGroup) {
        quick.push(customerGroup.items[0], customerGroup.items[1]);
      }
    }
    return quick.slice(0, 4);
  }, [primaryItems, navGroups, profile]);

  const handleNavClick = (id: ShellNavId) => {
    onSelectNav(id);
    setMobileMenuOpen(false);
  };

  const toggleGroup = (groupId: NavGroupId) => {
    setOpenGroups((prev) => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const itemLock = (id: ShellNavId): ItemLock => {
    if (id === 'book_parking' || id === 'discover') return null;
    if (id === 'manager' || id.startsWith('manager_')) {
      if (effectiveRole === 'parking_manager') return null;
      // A full admin session opens the manager workspace directly; there is no
      // need to switch the session's role (which would lock the admin console).
      if (profile?.role === 'admin' && effectiveRole === 'admin') return null;
      return profile ? 'manager' : 'auth';
    }
    if (id.startsWith('admin_')) {
      if (effectiveRole === 'admin') return null;
      return profile ? 'admin' : 'auth';
    }
    return profile ? null : 'auth';
  };

  const handleLockedNavigation = (lock: Exclude<ItemLock, null>) => {
    if (!profile) {
      setMobileMenuOpen(false);
      onOpenAuthModal();
      return;
    }
    // An admin is only locked out while deliberately previewing another role;
    // clicking the section restores the admin view the header select shows.
    if (profile.role === 'admin') {
      onSwitchAdminRole('admin');
      return;
    }
    // Customers and managers cannot enter another workspace, so say which account
    // the locked section needs instead of leaving the click with no effect.
    setMobileMenuOpen(false);
    notify(
      lock === 'admin'
        ? 'Admin features are locked. Sign in with an admin account to open this section.'
        : 'Manager features are locked. Sign in with a manager account to open this section.',
      'info'
    );
  };

  const paletteDestinations: PaletteDestination[] = useMemo(
    () =>
      allDestinations.map((destination) => ({
        id: destination.id,
        label: destination.label,
        group:
          navGroups.find((group) => group.items.some((item) => item.id === destination.id))
            ?.label ?? 'Quick links',
        icon: destination.icon,
        locked: itemLock(destination.id) !== null,
      })),
    // itemLock is derived from the session, so those inputs drive the flags.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allDestinations, navGroups, effectiveRole, profile]
  );

  const renderNavButton = (
    item: NavDestination,
    compact: boolean,
    scope: 'desktop' | 'mobile',
    nested = false
  ) => {
    const Icon = item.icon;
    const active = activeNav === item.id;
    const lock = itemLock(item.id);

    const showRailTip = (element: HTMLElement) => {
      if (!compact || scope !== 'desktop') return;
      const rect = element.getBoundingClientRect();
      setRailTooltip({ id: item.id, top: rect.top + rect.height / 2 });
    };

    return (
      <motion.button
        key={item.id}
        type="button"
        whileTap={{ scale: 0.98 }}
        title={lock ? LOCK_HINTS[lock] : undefined}
        aria-current={active ? 'page' : undefined}
        aria-disabled={Boolean(lock)}
        onClick={() => (lock ? handleLockedNavigation(lock) : handleNavClick(item.id))}
        onMouseEnter={(event) => showRailTip(event.currentTarget)}
        onMouseLeave={() => setRailTooltip(null)}
        onFocus={(event) => showRailTip(event.currentTarget)}
        onBlur={() => setRailTooltip(null)}
        className={`group relative flex w-full items-center overflow-hidden whitespace-nowrap rounded-lg border border-transparent text-xs font-medium slotix-transition cursor-pointer ${
          compact ? 'h-9 justify-center px-0' : nested ? 'h-9 gap-2.5 px-2.5' : 'h-10 gap-2.5 px-3'
        } ${
          active
            ? 'text-[#F2F6F8]'
            : lock
              ? 'text-[#5C6D75]'
              : 'text-[#8B9BA3] hover:bg-[#162228] hover:text-[#F2F6F8]'
        }`}
      >
        {active && (
          <motion.span
            layoutId={
              scope === 'desktop' ? 'slotix-sidebar-active' : 'slotix-sidebar-active-mobile'
            }
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="absolute inset-0 rounded-lg border border-white/[0.08] bg-[#162228]"
            aria-hidden="true"
          >
            <span className="absolute left-0 top-1/2 h-4 w-[2.5px] -translate-y-1/2 rounded-r-full bg-[#1CD4C6]" />
          </motion.span>
        )}
        <Icon
          className={`relative z-10 h-4 w-4 shrink-0 ${
            active ? 'text-[#1CD4C6]' : 'text-[#8B9BA3] group-hover:text-[#F2F6F8]'
          }`}
        />
        {!compact && (
          <motion.span
            initial={{ opacity: 0, x: -4 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="relative z-10 truncate"
          >
            {item.label}
          </motion.span>
        )}
        {lock && !compact && (
          <Lock
            aria-hidden="true"
            className="relative z-10 ml-auto h-3 w-3 shrink-0 text-[#5C6D75]"
          />
        )}
      </motion.button>
    );
  };

  /** Renders a group's items and, when asked, an 11px cluster label per section. */
  const renderGroupChildren = (
    items: NavDestination[],
    compact: boolean,
    scope: 'desktop' | 'mobile',
    withSections: boolean
  ) => {
    let currentSection = '';
    return items.map((item) => {
      const showLabel = withSections && item.section && item.section !== currentSection;
      if (item.section) currentSection = item.section;
      return (
        <React.Fragment key={item.id}>
          {showLabel && (
            <div
              className="px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5C6D75]"
              aria-hidden="true"
            >
              {item.section}
            </div>
          )}
          {renderNavButton(item, compact, scope, true)}
        </React.Fragment>
      );
    });
  };

  const renderNavigation = (compact: boolean, scope: 'desktop' | 'mobile') => (
    <nav className="obs-scroll flex-1 overflow-y-auto px-2 py-2.5" aria-label="Main navigation">
      {/* Core parking links */}
      <div className="space-y-0.5">
        {primaryItems.map((item) => renderNavButton(item, compact, scope, false))}
      </div>

      {navGroups.map((group) => {
        const GroupIcon = group.icon;
        const isGroupActive = group.items.some((i) => i.id === activeNav);
        const isExpanded = openGroups[group.id];

        // Collapsed rail: every destination stays reachable as an icon, and the
        // clusters are separated by a short divider instead of a label.
        if (compact) {
          return (
            <div key={group.id}>
              <div className="mx-auto my-2 h-px w-5 bg-white/[0.08]" aria-hidden="true" />
              <div className="space-y-0.5">
                {group.items.map((item) => renderNavButton(item, true, scope, true))}
              </div>
            </div>
          );
        }

        return (
          <div key={group.id} className="mt-3">
            <button
              type="button"
              aria-expanded={isExpanded}
              onClick={() => toggleGroup(group.id)}
              className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-[11px] font-semibold uppercase tracking-[0.08em] slotix-transition cursor-pointer ${
                isGroupActive ? 'text-[#1CD4C6]' : 'text-[#5C6D75] hover:text-[#8B9BA3]'
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <GroupIcon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{group.label}</span>
              </span>
              <motion.span
                animate={{ rotate: isExpanded ? 0 : -90 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="shrink-0"
                aria-hidden="true"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </motion.span>
            </button>

            <AnimatePresence initial={false}>
              {isExpanded && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <div className="space-y-0.5 pt-0.5">
                    {renderGroupChildren(group.items, false, scope, true)}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </nav>
  );

  const initials = (profile?.fullName ?? '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');

  /** Bottom account dock: identity, session state and a quiet sign-out. */
  const renderAccountDock = (compact: boolean) => (
    <div className="shrink-0 border-t border-white/[0.07] p-2">
      {profile ? (
        <div className="rounded-lg border border-white/[0.07] bg-[#111A1E] p-1.5">
          <div className={`flex items-center gap-2 ${compact ? 'flex-col' : ''}`}>
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-white/[0.08] bg-[#162228] text-[10px] font-semibold text-[#1CD4C6]">
              {initials || '?'}
            </span>
            {!compact && (
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11.5px] font-medium text-[#F2F6F8]">
                  {profile.fullName}
                </div>
                <div className="truncate text-[10px] capitalize text-[#5C6D75]">
                  {effectiveRole.replace('_', ' ')}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={onLogout}
              aria-label="Sign out"
              title="Sign out"
              className={`grid h-7 w-7 shrink-0 place-items-center rounded-md text-[#5C6D75] hover:bg-[#1C2A31] hover:text-rose-300 slotix-transition cursor-pointer ${
                compact ? 'h-6 w-6' : ''
              }`}
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
          {!compact && (
            <div className="mt-1.5 flex items-center gap-1.5 border-t border-white/[0.07] px-0.5 pt-1.5 text-[10px] text-[#5C6D75]">
              <span className="h-1 w-1 rounded-full bg-[#1CD4C6]" aria-hidden="true" />
              Session active
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={onOpenAuthModal}
          title="Sign in"
          className={`flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-[#1CD4C6] text-xs font-medium text-[#071316] hover:bg-[#19C4B7] slotix-press cursor-pointer ${
            compact ? 'px-0' : 'px-3'
          }`}
        >
          <LogIn className="h-4 w-4 shrink-0" />
          {!compact && <span>Sign in</span>}
        </button>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#0B1215] text-[#F2F6F8] overflow-x-clip">
      {/* Single Consolidated Primary Vertical Sidebar (Desktop & Tablet) */}
      <motion.aside
        initial={false}
        animate={{ width: collapsed ? 68 : 240 }}
        transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
        className="slotix-sidebar sticky top-0 z-40 hidden h-screen shrink-0 flex-col overflow-hidden border-r border-white/[0.07] lg:flex"
      >
        {/* Brand slot — same 56px height as the header hairline */}
        <div
          className={`flex h-14 shrink-0 items-center border-b border-white/[0.07] ${
            collapsed ? 'justify-center gap-1 px-1.5' : 'justify-between gap-2 px-3'
          }`}
        >
          <button
            type="button"
            onClick={() => handleNavClick('book_parking')}
            className="flex min-w-0 items-center gap-2.5 rounded-lg cursor-pointer"
            aria-label="Slotix AI home"
          >
            <SlotixLogo className={`shrink-0 ${collapsed ? 'h-6 w-6' : 'h-7 w-7'}`} />
            {!collapsed && (
              <motion.span
                initial={{ opacity: 0, x: -4 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                className="whitespace-nowrap text-[15px] font-semibold tracking-[-0.01em] text-[#F2F6F8]"
              >
                Slotix <span className="text-[#1CD4C6]">AI</span>
              </motion.span>
            )}
          </button>

          <motion.button
            type="button"
            onClick={() => setCollapsed((prev) => !prev)}
            whileTap={{ scale: 0.94 }}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-white/[0.07] text-[#8B9BA3] hover:bg-[#162228] hover:text-[#F2F6F8] slotix-transition cursor-pointer"
          >
            <motion.span
              animate={{ rotate: collapsed ? 180 : 0 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="grid place-items-center"
              aria-hidden="true"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </motion.span>
          </motion.button>
        </div>

        {/* Consolidated Navigation */}
        {renderNavigation(collapsed, 'desktop')}

        {renderAccountDock(collapsed)}
      </motion.aside>

      {/* Conditional slide-over drawer for tablet and mobile (<1024px) */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="fixed inset-0 bg-black/60 backdrop-blur-sm"
              onClick={() => setMobileMenuOpen(false)}
              aria-hidden="true"
            />
            <motion.aside
              role="dialog"
              aria-modal="true"
              aria-label="Navigation"
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
              className="relative z-10 flex h-full w-[272px] max-w-[85vw] flex-col border-r border-white/[0.07] bg-[#111A1E]"
            >
              <div className="flex h-14 shrink-0 items-center justify-between border-b border-white/[0.07] px-3">
                <div className="flex items-center gap-2.5">
                  <SlotixLogo className="h-7 w-7" />
                  <span className="text-[15px] font-semibold text-[#F2F6F8]">
                    Slotix <span className="text-[#1CD4C6]">AI</span>
                  </span>
                </div>
                <motion.button
                  type="button"
                  whileTap={{ scale: 0.94 }}
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="grid h-8 w-8 place-items-center rounded-lg text-[#8B9BA3] hover:bg-[#162228] hover:text-[#F2F6F8] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </motion.button>
              </div>

              {renderNavigation(false, 'mobile')}

              {renderAccountDock(false)}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* Main Content Column */}
      <div className="relative isolate flex-1 min-w-0 flex flex-col min-h-screen bg-[#0B1215]">
        <div className="slotix-aurora" aria-hidden="true" />
        {/* Non-intrusive Google Maps Demo Quota Notice */}
        {mapsQuotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2 text-xs md:text-sm text-center sticky top-0 z-50">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        {/* Sticky 56px telemetry bar */}
        <header
          className={`sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-2 border-b bg-[#0B1215]/88 px-3 backdrop-blur-md transition-colors duration-200 sm:gap-4 sm:px-4 lg:px-6 ${
            scrolled ? 'border-white/[0.11]' : 'border-white/[0.07]'
          }`}
        >
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <motion.button
              type="button"
              whileTap={{ scale: 0.95 }}
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#8B9BA3] hover:bg-[#162228] hover:text-[#F2F6F8] cursor-pointer lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </motion.button>
            <div className="flex shrink-0 items-center gap-2 lg:hidden">
              <SlotixLogo className="h-7 w-7" />
            </div>
            <AnimatePresence mode="wait" initial={false}>
              {/* Breadcrumb, not a heading: each page renders the single <h1>. */}
              <motion.div
                key={activeNav}
                initial={{ opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                className="flex min-w-0 items-center gap-1.5"
              >
                <span className="hidden truncate text-[11px] text-[#5C6D75] sm:block">
                  {activeGroupLabel}
                </span>
                <span className="hidden text-[11px] text-[#5C6D75] sm:block" aria-hidden="true">
                  /
                </span>
                <span className="truncate text-sm font-semibold tracking-[-0.02em] text-[#F2F6F8]">
                  {toSentenceCase(currentDest.label)}
                </span>
              </motion.div>
            </AnimatePresence>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              title="Switch facility"
              className="hidden h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#111A1E] px-2.5 text-[11px] font-medium text-[#DCE6E9] hover:border-white/[0.15] slotix-transition cursor-pointer xl:inline-flex"
            >
              <Building2 className="h-3.5 w-3.5 text-[#8B9BA3]" />
              <span className="max-w-[160px] truncate">All facilities</span>
              <ChevronDown className="h-3 w-3 text-[#5C6D75]" />
            </button>
            <span
              title="Time of the last ANPR telemetry poll"
              className={`hidden h-8 items-center gap-1.5 rounded-lg border bg-[#111A1E] px-2.5 text-[10.5px] text-[#8B9BA3] transition-colors duration-300 sm:inline-flex ${
                syncPulse ? 'border-[rgba(28,212,198,0.35)]' : 'border-white/[0.08]'
              }`}
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${
                  lastSync ? 'bg-[#1CD4C6] slotix-live-dot' : 'bg-[#5C6D75]'
                }`}
              />
              <span className="obs-mono tabular-nums">
                {lastSync ? formatClock(lastSync) : 'No sync'}
              </span>
            </span>
            <button
              type="button"
              onClick={toggleDemoSimulation}
              aria-pressed={demoEnabled}
              aria-label="Toggle demo simulation"
              title="Demo simulation: emits sample FastALPR reads so a live demo never shows an empty feed."
              className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium slotix-transition cursor-pointer ${
                demoEnabled
                  ? 'border-[#1CD4C6]/40 bg-[#1CD4C6]/10 text-[#1CD4C6]'
                  : 'border-white/[0.08] bg-[#111A1E] text-[#8B9BA3] hover:border-white/[0.15] hover:text-[#F2F6F8]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  demoEnabled ? 'bg-[#1CD4C6] slotix-live-dot' : 'bg-[#5C6D75]'
                }`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">{demoEnabled ? 'Demo on' : 'Demo'}</span>
            </button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.98 }}
              onClick={() => setPaletteOpen(true)}
              aria-label="Open quick switcher"
              className="inline-flex h-8 items-center gap-2 rounded-lg border border-white/[0.08] bg-[#111A1E] px-2.5 text-[11px] text-[#8B9BA3] hover:border-white/[0.15] hover:text-[#F2F6F8] slotix-transition cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Jump to…</span>
              <kbd className="hidden rounded border border-white/[0.08] bg-[#162228] px-1 py-0.5 font-mono text-[9.5px] text-[#5C6D75] md:inline">
                ⌘K
              </kbd>
            </motion.button>
            {authLoading ? (
              <span className="whitespace-nowrap text-xs text-[#8B9BA3]">Checking session...</span>
            ) : profile ? (
              <>
                {profile.role === 'admin' && (
                  <select
                    aria-label="Preview Role Workspace"
                    value={effectiveRole}
                    onChange={(e) => onSwitchAdminRole(e.target.value as AppRole)}
                    className="h-8 max-w-[136px] cursor-pointer rounded-lg border border-white/[0.08] bg-[#111A1E] px-2 text-[11px] font-medium text-[#1CD4C6] sm:max-w-none"
                  >
                    <option value="admin">Admin workspace</option>
                    <option value="parking_manager">Manager workspace</option>
                    <option value="normal_user">Customer workspace</option>
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => handleNavClick('profile')}
                  className="hidden h-8 items-center gap-2 whitespace-nowrap rounded-lg border border-white/[0.08] bg-[#111A1E] px-2.5 text-xs font-medium text-[#F2F6F8] hover:bg-[#162228] slotix-transition cursor-pointer sm:inline-flex"
                >
                  <UserCircle2 className="h-3.5 w-3.5 text-[#1CD4C6]" />
                  <span className="max-w-[140px] truncate">{profile.fullName}</span>
                </button>
              </>
            ) : (
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={onOpenAuthModal}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#1CD4C6] px-3 text-xs font-medium text-[#071316] hover:bg-[#19C4B7] cursor-pointer"
              >
                <LogIn className="h-3.5 w-3.5" />
                Sign in
              </motion.button>
            )}
          </div>
        </header>

        {authError && (
          <div className="bg-rose-500/10 border-b border-rose-500/35 px-4 py-2 text-xs text-rose-200 text-center">
            {authError}
          </div>
        )}

        {/* Active Workspace Viewport (padded bottom on mobile to clear bottom bar) */}
        <main className="relative z-10 flex-1 min-w-0 min-h-0 flex flex-col overflow-x-clip pb-14 md:pb-0">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (<768px) */}
      <nav
        aria-label="Mobile quick navigation"
        className="md:hidden fixed inset-x-0 bottom-0 z-40 h-14 bg-[#111A1E]/95 backdrop-blur-md border-t border-[#222A2E] px-1 flex items-center justify-around slotix-safe-bottom"
      >
        {mobileBarDestinations.map((item) => {
          const Icon = item.icon;
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleNavClick(item.id)}
              aria-current={active ? 'page' : undefined}
              className={`relative flex-1 flex flex-col items-center justify-center gap-0.5 h-12 rounded-xl text-[10px] font-medium slotix-transition cursor-pointer ${
                active ? 'text-[#1CD4C6]' : 'text-[#8B9BA3]'
              }`}
            >
              {active && (
                <motion.span
                  layoutId="slotix-mobile-active"
                  transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
                  className="absolute top-0.5 w-7 h-0.5 rounded-full bg-[#1CD4C6]"
                  aria-hidden="true"
                />
              )}
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate max-w-[68px]">{item.shortLabel}</span>
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => (profile ? setMobileMenuOpen(true) : onOpenAuthModal())}
          className="flex-1 flex flex-col items-center justify-center gap-0.5 h-12 rounded-xl text-[10px] font-medium text-[#8B9BA3] hover:text-[#F2F6F8] slotix-transition cursor-pointer"
        >
          {profile ? (
            <>
              <Menu className="w-4 h-4 shrink-0" />
              <span>More</span>
            </>
          ) : (
            <>
              <LogIn className="w-4 h-4 shrink-0 text-[#1CD4C6]" />
              <span className="text-[#1CD4C6]">Sign In</span>
            </>
          )}
        </button>
      </nav>

      {/* Collapsed rail tooltip: fixed, so the scrolling nav cannot clip it. */}
      <AnimatePresence>
        {railTooltip && (
          <motion.span
            key={`rail-tip-${railTooltip.id}`}
            initial={{ opacity: 0, x: -4 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12, ease: [0.22, 1, 0.36, 1] }}
            style={{ top: railTooltip.top, left: 76 }}
            className="pointer-events-none fixed z-[60] -translate-y-1/2 whitespace-nowrap rounded-md border border-white/[0.1] bg-[#162228] px-2.5 py-1.5 text-xs text-[#F2F6F8]"
            role="tooltip"
          >
            {allDestinations.find((d) => d.id === railTooltip.id)?.label ?? ''}
          </motion.span>
        )}
      </AnimatePresence>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        destinations={paletteDestinations}
        onSelectDestination={(id) => {
          const lock = itemLock(id as ShellNavId);
          if (lock) handleLockedNavigation(lock);
          else handleNavClick(id as ShellNavId);
        }}
        onSelectFacility={(locationId) => {
          window.dispatchEvent(
            new CustomEvent('slotix:select-facility', { detail: { locationId } })
          );
        }}
        canReadLiveData={
          Boolean(profile) &&
          (effectiveRole === 'admin' || effectiveRole === 'parking_manager')
        }
      />
    </div>
  );
}
