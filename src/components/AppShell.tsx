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
  ChevronRight,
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
import { ActionButton, SlotixLogo } from './ui/SlotixUI';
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

  useEffect(() => {
    const handler = () => setLastSync(Date.now());
    window.addEventListener('slotix:telemetry-sync', handler);
    return () => window.removeEventListener('slotix:telemetry-sync', handler);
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
      if (window.innerWidth >= 768 && window.innerWidth < 1280) {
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
        const activeRail = active && !compact && !nested ? 'slotix-nav-rail' : '';

    return (
      <button
        key={item.id}
        type="button"
        title={lock ? LOCK_HINTS[lock] : compact ? item.label : undefined}
        aria-current={active ? 'page' : undefined}
        aria-disabled={Boolean(lock)}
        onClick={() => (lock ? handleLockedNavigation(lock) : handleNavClick(item.id))}
        className={`relative w-full flex items-center ${activeRail} ${
          compact ? 'justify-center px-2' : nested ? 'justify-start px-2.5' : 'justify-start px-3'
        } gap-2.5 ${
          nested ? 'py-2 min-h-[38px]' : 'py-2.5 min-h-[42px]'
        } rounded-xl text-xs font-medium slotix-transition slotix-press whitespace-nowrap cursor-pointer border ${
          active
            ? 'text-[#1CD4C6] border-[#1CD4C6]/40'
            : lock
              ? 'bg-transparent text-[#5C6D75] border-transparent'
              : 'bg-transparent text-[#8B9BA3] border-transparent hover:bg-[#111A1E]/75 hover:text-[#F2F6F8] hover:translate-x-0.5'
        }`}
      >
        {active && (
          <motion.span
            layoutId={`slotix-nav-active-${scope}`}
            transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
            className="absolute inset-0 rounded-xl border border-[#1CD4C6]/20 bg-[linear-gradient(90deg,rgba(28,212,198,0.16),rgba(28,212,198,0.03))] shadow-[0_10px_26px_-18px_rgba(28,212,198,0.85)]"
            aria-hidden="true"
          />
        )}
        <Icon
          className={`relative z-10 w-4 h-4 shrink-0 ${
            active ? 'text-[#1CD4C6]' : 'text-[#8B9BA3]'
          }`}
        />
        {!compact && <span className="relative z-10 truncate">{item.label}</span>}
        {lock && (
          <Lock
            aria-hidden="true"
            className={`relative z-10 w-3 h-3 shrink-0 text-[#5C6D75] ${
              compact ? 'absolute top-1 right-1 z-20' : 'ml-auto'
            }`}
          />
        )}
      </button>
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
            <div className="obs-label px-2.5 pb-0.5 pt-2.5" aria-hidden="true">
              {item.section}
            </div>
          )}
          {renderNavButton(item, compact, scope, true)}
        </React.Fragment>
      );
    });
  };

  const renderNavigation = (compact: boolean, scope: 'desktop' | 'mobile') => (
    <nav className="flex-1 px-2.5 py-3.5 space-y-3 overflow-y-auto" aria-label="Main navigation">
      {/* Core Parking Links */}
      <div className="space-y-1">
        {primaryItems.map((item) => renderNavButton(item, compact, scope, false))}
      </div>

      {/* Expandable Workspace Groups */}
      {navGroups.map((group) => {
        const GroupIcon = group.icon;
        const isGroupActive = group.items.some((i) => i.id === activeNav);
        const isExpanded = openGroups[group.id];

        if (compact) {
          // In compact tablet icon-rail mode: show group anchor + active group child icons
          return (
            <div key={group.id} className="pt-2.5 border-t border-[#222A2E]/80 space-y-1">
              <button
                type="button"
                title={`${group.label} — Expand menu`}
                onClick={() => {
                  setCollapsed(false);
                  setOpenGroups((prev) => ({ ...prev, [group.id]: true }));
                }}
                className={`w-full flex items-center justify-center px-2 py-2 min-h-[38px] rounded-xl text-xs font-semibold slotix-transition slotix-press cursor-pointer border ${
                  isGroupActive
                    ? 'bg-[#111A1E]/70 text-[#1CD4C6] border-[#1CD4C6]/30'
                    : 'text-[#8B9BA3] border-transparent hover:bg-[#111A1E]/60 hover:text-[#F2F6F8]'
                }`}
              >
                <GroupIcon className="w-4 h-4 shrink-0" />
              </button>

              {(isGroupActive || group.items.some((item) => itemLock(item.id) !== null)) &&
                renderGroupChildren(group.items, true, scope, false)}
            </div>
          );
        }

        return (
          <div key={group.id} className="pt-2.5 border-t border-[#222A2E]/80 space-y-1">
            <button
              type="button"
              aria-expanded={isExpanded}
              onClick={() => toggleGroup(group.id)}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2 min-h-[38px] rounded-xl text-[11px] font-semibold uppercase tracking-wider slotix-transition cursor-pointer ${
                isGroupActive
                  ? 'text-[#1CD4C6] bg-[#111A1E]/45'
                  : 'text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#111A1E]/40'
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                <GroupIcon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{group.label}</span>
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${
                  isExpanded ? 'rotate-0' : '-rotate-90'
                }`}
              />
            </button>

            <AnimatePresence initial={false}>
              {isExpanded && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                  className="overflow-hidden"
                >
                  <div className="pl-2.5 ml-2.5 border-l border-[#222A2E]/90 space-y-1 pt-0.5 pb-1">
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

  return (
    <div className="min-h-screen flex bg-[#0B1215] text-[#F2F6F8] overflow-x-clip">
      {/* Single Consolidated Primary Vertical Sidebar (Desktop & Tablet) */}
      <aside
        className={`slotix-sidebar hidden md:flex flex-col shrink-0 border-r border-[#222A2E] sticky top-0 h-screen z-40 transition-[width] duration-200 ease-out ${
          collapsed ? 'w-[72px]' : 'w-[236px]'
        }`}
      >
        {/* Brand Header */}
        <div
          className={`h-[57px] px-3.5 border-b border-[#222A2E] flex items-center ${
            collapsed ? 'justify-center' : 'justify-between'
          } gap-2 shrink-0`}
        >
          <button
            type="button"
            onClick={() => handleNavClick('book_parking')}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer"
            aria-label="Slotix AI Home"
          >
            <span className="slotix-logo-glow shrink-0">
              <SlotixLogo className="w-8 h-8 shrink-0" />
            </span>
            {!collapsed && (
              <div className="text-left">
                <span className="text-base font-extrabold tracking-tight text-[#F2F6F8] block leading-none">
                  Slotix <span className="slotix-text-gradient">AI</span>
                </span>
              </div>
            )}
          </button>

          {!collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(true)}
              aria-label="Collapse sidebar"
              title="Collapse sidebar"
              className="p-1.5 rounded-lg text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] slotix-transition cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Consolidated Navigation */}
        {renderNavigation(collapsed, 'desktop')}

        {/* Sidebar Footer: Account & Expand Toggle */}
        <div className="p-2.5 border-t border-[#222A2E] space-y-2 shrink-0">
          {collapsed && (
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              aria-label="Expand sidebar"
              title="Expand sidebar"
              className="w-full flex items-center justify-center py-2 rounded-xl text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] slotix-transition cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          )}

          {profile ? (
            <div
              className={`rounded-xl bg-[#111A1E] border border-[#222A2E] ${
                collapsed ? 'p-2 flex flex-col items-center gap-2' : 'p-2.5 space-y-2'
              }`}
            >
              {!collapsed && (
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#F2F6F8] truncate">
                    {profile.fullName}
                  </div>
                  <div className="text-[11px] text-[#8B9BA3] capitalize truncate">
                    {effectiveRole.replace('_', ' ')}
                  </div>
                </div>
              )}
              <button
                type="button"
                onClick={onLogout}
                title="Sign Out"
                className={`w-full flex items-center justify-center gap-2 rounded-lg bg-[#162228] hover:bg-rose-500/20 hover:text-rose-300 border border-[#32383B] hover:border-rose-500/40 text-xs font-medium text-[#F2F6F8] slotix-transition slotix-press cursor-pointer ${
                  collapsed ? 'p-2' : 'py-1.5 px-2.5'
                }`}
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" />
                {!collapsed && <span>Sign Out</span>}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuthModal}
              title="Sign In"
              className={`w-full flex items-center justify-center gap-2 rounded-xl bg-[#1CD4C6] hover:bg-[#15B8AB] text-[#0B1215] font-bold text-xs slotix-transition slotix-press cursor-pointer ${
                collapsed ? 'p-2.5' : 'py-2.5 px-3'
              }`}
            >
              <LogIn className="w-4 h-4 shrink-0" />
              {!collapsed && <span>Sign In</span>}
            </button>
          )}
        </div>
      </aside>

      {/* Mobile Slide-Over Sidebar Drawer (Animated) */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <div className="md:hidden fixed inset-0 z-50 flex">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="fixed inset-0 bg-[#0B1215]/80 backdrop-blur-sm"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="relative w-72 max-w-[85vw] bg-[#111A1E] border-r border-[#222A2E] flex flex-col h-full z-10 shadow-2xl"
            >
              <div className="h-[52px] px-4 border-b border-[#222A2E] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2.5">
                  <SlotixLogo className="w-7 h-7" />
                  <span className="text-base font-extrabold text-[#F2F6F8]">
                    Slotix <span className="slotix-text-gradient">AI</span>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Close navigation menu"
                  className="p-2 rounded-lg text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {renderNavigation(false, 'mobile')}

              <div className="p-3 border-t border-[#222A2E] shrink-0">
                {profile ? (
                  <div className="space-y-2.5">
                    <div className="text-xs font-semibold text-[#F2F6F8] truncate">
                      {profile.fullName}
                    </div>
                    <div className="text-[11px] text-[#8B9BA3] capitalize">
                      {effectiveRole.replace('_', ' ')}
                    </div>
                    <ActionButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        onLogout();
                      }}
                      className="w-full"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      Sign Out
                    </ActionButton>
                  </div>
                ) : (
                  <ActionButton
                    variant="primary"
                    size="md"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onOpenAuthModal();
                    }}
                    className="w-full"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Sign In
                  </ActionButton>
                )}
              </div>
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

        {/* Consistent Top Header (52px on mobile, 57px on md+) */}
        <header className="relative h-14 shrink-0 border-b border-white/[0.07] bg-[#0B1215]/90 px-3 backdrop-blur-md sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-30">
          {/* A hairline sweeps across the header whenever the workspace changes. */}
          <motion.span
            key={`nav-sweep-${activeNav}`}
            initial={{ scaleX: 0, opacity: 0.9 }}
            animate={{ scaleX: 1, opacity: 0 }}
            transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-px origin-left bg-[linear-gradient(90deg,#1CD4C6,#5CC9DE,transparent)]"
          />
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="md:hidden p-2 -ml-1 rounded-lg text-[#8B9BA3] hover:text-[#F2F6F8] hover:bg-[#162228] cursor-pointer min-w-[40px] min-h-[40px] flex items-center justify-center"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 md:hidden shrink-0">
              <SlotixLogo className="w-7 h-7" />
            </div>
            <AnimatePresence mode="wait" initial={false}>
              {/* Breadcrumb, not a heading: each page renders the single <h1>. */}
              <motion.div
                key={activeNav}
                initial={{ opacity: 0, y: 5 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -5 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                className="min-w-0"
              >
                <span className="block truncate text-[10px] font-medium uppercase tracking-[0.08em] text-[#5C6D75]">
                  {activeGroupLabel}
                </span>
                <span className="block truncate text-sm font-semibold tracking-[-0.02em] text-[#F2F6F8] lg:text-base">
                  {toSentenceCase(currentDest.label)}
                </span>
              </motion.div>
            </AnimatePresence>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              title="Switch facility"
              className="hidden items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111A1E] px-2.5 py-1.5 text-[11px] font-medium text-[#DCE6E9] hover:border-white/[0.13] slotix-transition cursor-pointer lg:inline-flex"
            >
              <Building2 className="h-3.5 w-3.5 text-[#8B9BA3]" />
              <span className="max-w-[132px] truncate">All facilities</span>
              <ChevronDown className="h-3 w-3 text-[#5C6D75]" />
            </button>
            <span
              title="Time of the last ANPR telemetry poll"
              className="hidden items-center gap-1.5 rounded-lg border border-white/[0.07] bg-[#111A1E] px-2.5 py-1.5 text-[10.5px] text-[#8B9BA3] sm:inline-flex"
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
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-2 sm:py-1.5 text-[11px] font-medium slotix-transition cursor-pointer ${
                demoEnabled
                  ? 'border-[#1CD4C6]/40 bg-[#1CD4C6]/10 text-[#1CD4C6]'
                  : 'border-[#222A2E] bg-[#111A1E] text-[#8B9BA3] hover:text-[#F2F6F8]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  demoEnabled ? 'bg-[#1CD4C6] slotix-live-dot' : 'bg-[#5C6D75]'
                }`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">{demoEnabled ? 'Demo ON' : 'Demo'}</span>
            </button>
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Open quick switcher"
              className="inline-flex items-center gap-2 rounded-lg border border-[#222A2E] bg-[#111A1E] px-2.5 py-2 sm:py-1.5 text-[11px] text-[#8B9BA3] hover:border-[#32383B] hover:text-[#F2F6F8] obs-interactive cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">Quick switch</span>
              <kbd className="hidden lg:inline rounded border border-white/[0.08] bg-[#162228] px-1 py-0.5 font-mono text-[9.5px] text-[#5C6D75]">
                ⌘K
              </kbd>
            </button>
            {authLoading ? (
              <span className="text-xs text-[#8B9BA3] whitespace-nowrap">Checking session...</span>
            ) : profile ? (
              <>
                {profile.role === 'admin' && (
                  <select
                    aria-label="Preview Role Workspace"
                    value={effectiveRole}
                    onChange={(e) => onSwitchAdminRole(e.target.value as AppRole)}
                    className="rounded-lg bg-[#111A1E] border border-[#222A2E] px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs text-[#1CD4C6] font-medium cursor-pointer max-w-[136px] sm:max-w-none"
                  >
                    <option value="admin">Admin workspace</option>
                    <option value="parking_manager">Manager workspace</option>
                    <option value="normal_user">Customer workspace</option>
                  </select>
                )}
                <button
                  type="button"
                  onClick={() => handleNavClick('profile')}
                  className="hidden sm:inline-flex items-center gap-2 rounded-lg bg-[#111A1E] hover:bg-[#162228] border border-[#222A2E] px-3 py-1.5 text-xs font-medium text-[#F2F6F8] slotix-transition cursor-pointer whitespace-nowrap"
                >
                  <UserCircle2 className="w-3.5 h-3.5 text-[#1CD4C6]" />
                  <span className="max-w-[140px] truncate">{profile.fullName}</span>
                </button>
              </>
            ) : (
              <ActionButton variant="primary" size="sm" onClick={onOpenAuthModal}>
                Sign In
              </ActionButton>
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
