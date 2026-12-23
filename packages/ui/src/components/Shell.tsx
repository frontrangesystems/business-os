import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { ArrowUp, ChevronRight, MessageSquare } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { logoToneClass, useBranding } from '../lib/branding';
import { Api, type WireAudience } from '../lib/api';
import { NavIcon } from './NavIcon';
import { FeedbackDialog } from './FeedbackDialog';
import { canSee, isFocused, useNavPolicy } from '../lib/nav-policy';
import { useScrollMemory } from '../lib/scroll-memory';
import { arrangeNav, isCurrent, type ArrangedGroup, type NavGroup, type NavLinkItem } from '../lib/nav-groups';

interface ModuleNav {
  slug: string;
  displayName: string;
  defaultAudience?: WireAudience;
  pages: Array<{ path: string; navLabel?: string; navIcon?: string; audience?: WireAudience }>;
}

/**
 * AudienceTag enforcement (nav side): a page/module is admin-only iff its
 * effective audience is {kind:'admins'} — per-page audience wins, falling back
 * to the module's defaultAudience, falling back to everyone. Non-admins never
 * see admin-only nav entries (the route is also guarded; see app.tsx).
 */
function isVisibleTo(
  effective: WireAudience | undefined,
  isAdmin: boolean,
): boolean {
  if (effective?.kind === 'admins') return isAdmin;
  return true; // everyone (default) or unknown
}

const NAV_OPEN_KEY = 'businessos.nav.open';

function readNavOpen(): boolean {
  try {
    // Default open; only a stored 'false' collapses the sidebar on load.
    return window.localStorage.getItem(NAV_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

/**
 * Phone width (below Tailwind's md). Read synchronously, so a phone's first
 * paint already has the sidebar closed instead of showing it and sliding shut.
 */
// The exact complement of Tailwind's md (min-width: 768px), so no fractional width falls between them.
const NARROW = 'not all and (min-width: 768px)';
function subscribeNarrow(onChange: () => void): () => void {
  const mq = window.matchMedia(NARROW);
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}
function useIsNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);
}

/** React 18 doesn't know `inert`; set it on the element directly. */
function useInert(ref: React.RefObject<HTMLElement>, on: boolean): void {
  useEffect(() => { ref.current?.toggleAttribute('inert', on); }, [ref, on]);
}

/** The groups someone opened or closed themselves, by label. */
const GROUPS_KEY = 'businessos.nav.groups';
function readGroups(): Record<string, boolean> {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(GROUPS_KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

/** True while the element is on screen at all. */
function useOnScreen(ref: React.RefObject<HTMLElement>): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    if (!ref.current) return;
    // The top bar covers the first 60px, so a sliver behind it doesn't count.
    const io = new IntersectionObserver(([e]) => setOn(e?.isIntersecting ?? true), { rootMargin: '-60px 0px 0px 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [ref]);
  return on;
}

const NAV_ID = 'bos-sidebar';

export function Shell(): JSX.Element {
  const { state, isAdmin, logout } = useAuth();
  const branding = useBranding();
  const navigate = useNavigate();
  const user = state.kind === 'authenticated' ? state.user : null;
  const [modules, setModules] = useState<ModuleNav[]>([]);
  // Desktop: an inline rail that pushes the page, open or closed as last left (persisted).
  const [railOpen, setRailOpen] = useState<boolean>(readNavOpen);
  // Phone: a drawer over the page, closed on every load and never persisted,
  // so a phone visit can't change the desktop preference.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const narrow = useIsNarrow();
  const navOpen = narrow ? drawerOpen : railOpen;
  const location = useLocation();
  useScrollMemory();
  const navRef = useRef<HTMLElement>(null);
  const firstLinks = useRef<HTMLDivElement>(null);
  const navOnScreen = useOnScreen(firstLinks);
  const aside = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const hamburger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const [version, setVersion] = useState<string | null>(null);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const feedbackButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(NAV_OPEN_KEY, String(railOpen));
    } catch {
      // localStorage unavailable (private mode / SSR) — collapse state just
      // won't persist, which is fine.
    }
  }, [railOpen]);

  // The drawer closes when the page changes (including back), and when the
  // screen becomes wide (rotation, a resized window).
  useEffect(() => { setDrawerOpen(false); }, [location.pathname, location.search, narrow]);

  // A closed nav can't be tabbed into or read; an open drawer keeps focus inside itself.
  // These must run before the drawer effect below: focusing an inert element does nothing.
  useInert(aside, !navOpen);
  useInert(mainRef, narrow && drawerOpen);

  // Drawer open: Escape closes it, the page behind doesn't scroll, focus goes
  // in; closed again: focus returns to the hamburger.
  useEffect(() => {
    if (!(narrow && drawerOpen)) {
      if (wasOpen.current) hamburger.current?.focus({ preventScroll: true });
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    closeButton.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') setDrawerOpen(false); };
    document.addEventListener('keydown', onKey);
    document.documentElement.classList.add('overflow-hidden');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.documentElement.classList.remove('overflow-hidden');
    };
  }, [narrow, drawerOpen]);

  useEffect(() => {
    if (state.kind !== 'authenticated') return;
    Api.listModules()
      .then((r) =>
        setModules(
          r.modules.map((m) => ({
            slug: m.slug,
            displayName: m.displayName,
            defaultAudience: m.defaultAudience,
            pages: m.uiPages,
          })),
        ),
      )
      .catch(() => {
        // /api/modules may not exist on older cores or when no modules are wired.
        setModules([]);
      });
  }, [state.kind]);

  useEffect(() => {
    if (state.kind !== 'authenticated') return;
    Api.getMeta()
      .then((r) => setVersion(r.version))
      .catch(() => {
        // /api/meta may not exist on older cores — just omit the version.
        setVersion(null);
      });
  }, [state.kind]);

  // Filter module nav by AudienceTag. A module is hidden entirely when admin-only
  // and the user isn't an admin; otherwise individual pages are filtered.
  const roles = state.kind === 'authenticated' ? state.user.roles : [];
  const policy = useNavPolicy();
  const focused = isFocused(policy, roles);
  const visibleModules = modules
    .filter((m) => isVisibleTo(m.defaultAudience, isAdmin) && canSee(m.defaultAudience, roles))
    .map((m) => ({
      ...m,
      pages: m.pages.filter((p) =>
        isVisibleTo(p.audience ?? m.defaultAudience, isAdmin) && canSee(p.audience ?? m.defaultAudience, roles),
      ),
    }));

  const top: NavLinkItem[] = [
    ...(focused ? [] : [{ to: '/dashboard', label: 'Dashboard', icon: 'layout-dashboard' }, { to: '/agents', label: 'Agents', icon: 'bot' }]),
    // Admin only: every write there is requireRole('admin') on the server, and the route is guarded too.
    ...(isAdmin ? [{ to: '/connectors', label: 'Connectors', icon: 'plug' }] : []),
  ];
  const modulePages: NavLinkItem[] = visibleModules.flatMap((m): NavLinkItem[] =>
    m.pages.length === 0
      ? [{ to: `/modules/${m.slug}`, label: m.displayName, icon: 'briefcase' }]
      : m.pages.filter((p) => p.navLabel).map((p) => ({
          to: `/modules/${m.slug}${p.path ? '/' + p.path : ''}`, label: p.navLabel!, icon: p.navIcon,
          // A module's index page is a prefix of its other pages; match it exactly.
          end: !p.path,
        })));
  const operator: NavLinkItem[] = [
    ...(isAdmin ? [{ to: '/status', label: 'Status', icon: 'activity' }, { to: '/logs', label: 'Logs', icon: 'file-text' }, { to: '/feedback', label: 'Feedback', icon: 'inbox' }] : []),
    ...(focused ? [] : [{ to: '/audit', label: 'Audit log', icon: 'scroll-text' }]),
    ...(isAdmin ? [{ to: '/modules-admin', label: 'Modules', icon: 'boxes' }, { to: '/users', label: 'Users', icon: 'user-cog' }] : []),
  ];
  const paths = (list: NavLinkItem[]): string[] => list.map((i) => i.to);
  const groups: NavGroup[] = focused
    ? [{ pages: paths([...top, ...modulePages, ...operator]) }]
    : policy.groups ?? [{ pages: paths(top) }, { label: 'Modules', pages: paths(modulePages) }, { label: 'Operator', pages: paths(operator) }];
  const arranged = arrangeNav([...top, ...modulePages, ...operator], groups);

  // Desktop: the menu scrolls away with a long page, and the top bar's button goes back up to it.
  const toMenu = !narrow && railOpen && !navOnScreen;
  const pressMenu = (): void => {
    if (narrow) { setDrawerOpen((o) => !o); return; }
    // A collapsed rail opened from far down the page would open out of sight.
    if (toMenu || (!railOpen && window.scrollY > 0)) {
      setRailOpen(true);
      window.scrollTo(0, 0);
      // After the rail stops being inert.
      requestAnimationFrame(() => navRef.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true }));
      return;
    }
    setRailOpen((o) => !o);
  };

  return (
    <div className="flex min-h-dvh bg-ink-50 text-ink-900 dark:bg-ink-950 dark:text-ink-100">
      <a
        href="#content"
        onClick={(e) => { e.preventDefault(); mainRef.current?.focus({ preventScroll: true }); }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:font-medium dark:focus:bg-ink-900"
      >
        Skip to content
      </a>
      {narrow && (
        // Pointer-only: the Close button in the drawer is the accessible way out.
        <div
          aria-hidden="true"
          onClick={() => setDrawerOpen(false)}
          className={`fixed inset-0 z-30 bg-ink-950/40 transition-opacity duration-200 motion-reduce:transition-none ${drawerOpen ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        />
      )}
      <aside
        id={NAV_ID}
        ref={aside}
        role={narrow ? 'dialog' : undefined}
        aria-modal={narrow && drawerOpen ? true : undefined}
        aria-label={narrow ? 'Menu' : undefined}
        // Tapping a link closes the drawer, even when it's the page already open.
        onClick={(e) => { if (narrow && (e.target as Element).closest('a')) setDrawerOpen(false); }}
        className={
          narrow
            ? // Visible at once on open (so focus can land in it); hidden only after the slide out.
              `fixed inset-y-0 left-0 z-40 w-60 overflow-y-auto overscroll-contain border-r border-ink-200 bg-white shadow-xl motion-reduce:transition-none dark:border-ink-800 dark:bg-ink-900 ${
                drawerOpen ? 'visible translate-x-0 transition-transform duration-200 ease-out' : 'invisible -translate-x-full transition-[transform,visibility] duration-150 ease-in'
              }`
            : `shrink-0 overflow-hidden border-r border-ink-200 bg-white transition-[width] duration-300 ease-in-out motion-reduce:transition-none dark:border-ink-800 dark:bg-ink-900 ${
                railOpen ? 'w-60' : 'max-h-dvh w-0 self-start border-r-0'
              }`
        }
      >
        {/* Fixed inner width so labels don't reflow while the rail animates. */}
        <div className={`flex w-60 flex-col ${narrow ? 'min-h-full' : 'min-h-dvh'}`}>
        <div
          className={
            branding?.headerBackground === 'dark'
              ? 'border-b border-ink-800 bg-ink-900 px-5 py-3 text-ink-50'
              : branding?.headerBackground === 'light'
                ? 'border-b border-ink-200 bg-white px-5 py-3 text-ink-900'
                : 'border-b border-ink-200 px-5 py-3 dark:border-ink-800'
          }
        >
          {narrow && (
            <button
              ref={closeButton}
              type="button"
              aria-label="Close menu"
              onClick={() => setDrawerOpen(false)}
              className="float-right -mr-3 -mt-1 flex h-11 w-11 items-center justify-center rounded-md text-ink-600 hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-ink-100"
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <line x1="6" y1="6" x2="18" y2="18" />
                <line x1="18" y1="6" x2="6" y2="18" />
              </svg>
            </button>
          )}
          {/* A small logo sits beside the name; a wide one takes the line above it. */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          {branding?.logoUrl && (
            <img
              src={branding.logoUrl}
              alt={branding.businessName}
              // Monochrome logos flip with the theme so they always contrast with the header background.
              className={`h-8 w-auto max-w-full ${logoToneClass(branding.logoTone)}`}
            />
          )}
          <div>
          <div className="text-sm font-semibold tracking-tight">
            {branding?.businessName ?? 'Business OS'}
          </div>
          <div
            className={
              branding?.headerBackground === 'dark'
                ? 'mt-0.5 text-xs text-ink-400'
                : 'mt-0.5 text-xs text-ink-500 dark:text-ink-400'
            }
          >
            {branding?.businessName ? 'Business OS' : 'Operator console'}
          </div>
          </div>
          </div>
        </div>
        <nav ref={navRef} aria-label="Main" className="relative flex flex-1 flex-col p-3 text-sm md:py-1">
          {/* Marks where the first links are: once they've scrolled away, the top bar's button goes back up. */}
          <div ref={firstLinks} aria-hidden="true" className="pointer-events-none absolute h-24 w-px" />
          {arranged.map((g, i) => <NavSection key={g.label ?? `group-${i}`} group={g} first={i === 0} pathname={location.pathname} />)}
        </nav>
        {/* Feedback is for everyone signed in, focused users included. */}
        <div className="border-t border-ink-200 px-3 py-1 text-sm dark:border-ink-800">
          <button
            type="button"
            onClick={() => {
              // On a phone the drawer closes first so the dialog isn't stacked on it.
              if (narrow) setDrawerOpen(false);
              setFeedbackOpen(true);
            }}
            className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-ink-600 transition-colors hover:bg-ink-50 hover:text-ink-900 md:min-h-0 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-ink-100"
          >
            <NavIcon name="message-square" />
            <span className="min-w-0 truncate">Send feedback</span>
          </button>
        </div>
        <div className="border-t border-ink-200 px-5 py-2.5 text-xs text-ink-500 dark:border-ink-800 dark:text-ink-400">
          <div className="truncate font-mono">{user?.email ?? '—'}</div>
          <div className="mt-1 flex items-center gap-4">
            <NavLink to="/settings" className="-mx-2 inline-flex min-h-11 items-center px-2 text-accent transition-colors hover:text-accent-hover hover:underline aria-[current=page]:font-semibold md:mx-0 md:min-h-0 md:px-0">
              {isAdmin ? 'Account & system' : 'Account'}
            </NavLink>
            <button
              className="-mx-2 inline-flex min-h-11 items-center px-2 text-accent transition-colors hover:text-accent-hover hover:underline md:mx-0 md:min-h-0 md:px-0"
              onClick={async () => {
                await logout();
                navigate('/login');
              }}
            >
              Sign out
            </button>
            {version && (
              <span className="ml-auto font-mono text-[11px]" title="Running version">
                v{version}
              </span>
            )}
          </div>
        </div>
        </div>
      </aside>
      <main ref={mainRef} id="content" tabIndex={-1} className="flex min-w-0 focus-visible:ring-0 focus-visible:ring-offset-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex [&_button]:-scroll-mt-[4.5rem] items-center gap-3 border-b border-ink-200 bg-white/95 px-4 py-3 backdrop-blur dark:border-ink-800 dark:bg-ink-900/95">
          <button
            ref={hamburger}
            type="button"
            onClick={pressMenu}
            aria-label={toMenu ? 'Menu, back to the top' : navOpen ? 'Collapse menu' : 'Open menu'}
            aria-expanded={toMenu ? undefined : navOpen}
            aria-controls={NAV_ID}
            className="flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-md text-sm font-medium md:h-9 md:min-w-9 md:px-2 text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-ink-100"
          >
            {toMenu ? <><ArrowUp className="size-4" aria-hidden="true" />Menu</> : (
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
            )}
          </button>
          {!navOpen && (
            <span className="truncate text-sm font-semibold tracking-tight">
              {branding?.businessName ?? 'Business OS'}
            </span>
          )}
          {narrow && (
            <button
              ref={feedbackButton}
              type="button"
              onClick={() => setFeedbackOpen(true)}
              className="ml-auto inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-ink-100"
            >
              <MessageSquare className="size-5" strokeWidth={1.75} aria-hidden="true" />
              Feedback
            </button>
          )}
        </header>
        <div className="flex-1">
          <Outlet />
        </div>
      </main>
      <FeedbackDialog
        open={feedbackOpen}
        onOpenChange={setFeedbackOpen}
        version={version}
        // On a phone the drawer button that opened it is now hidden and inert;
        // land on the top bar's Feedback button instead.
        onCloseAutoFocus={(e) => {
          if (!narrow) return;
          e.preventDefault();
          (feedbackButton.current ?? hamburger.current)?.focus({ preventScroll: true });
        }}
      />
    </div>
  );
}

/** One group: its label, or for one that can close, a button; then its links. */
function NavSection({ group, first, pathname }: { group: ArrangedGroup; first: boolean; pathname: string }): JSX.Element {
  const id = useId();
  const { label } = group;
  const [saved, setSaved] = useState<boolean | undefined>(() => (label ? readGroups()[label] : undefined));
  // Landing on one of its pages opens it; closing it again holds until the page changes.
  const [here, setHere] = useState<{ pathname: string; open: boolean } | null>(null);
  useEffect(() => { setHere(null); }, [pathname]);
  const open = !group.closed
    || (here?.pathname === pathname ? here.open : group.items.some((i) => isCurrent(i, pathname)) || (saved ?? false));
  const toggle = (): void => {
    setHere({ pathname, open: !open });
    setSaved(!open);
    try {
      window.localStorage.setItem(GROUPS_KEY, JSON.stringify({ ...readGroups(), [label!]: !open }));
    } catch {
      // Not remembered without localStorage, which is fine.
    }
  };
  return (
    <div className={first ? '' : 'mt-1.5'}>
      {label && (group.closed ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={toggle}
          className="flex min-h-11 w-full items-center gap-1.5 rounded-md px-3 text-left text-xs font-semibold text-ink-500 transition-colors hover:bg-ink-50 hover:text-ink-900 md:min-h-[1.875rem] dark:text-ink-400 dark:hover:bg-ink-800 dark:hover:text-ink-100"
        >
          {label}
          <ChevronRight className={`size-3.5 transition-transform duration-150 ease-out motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} aria-hidden="true" />
        </button>
      ) : (
        <div id={`${id}-label`} className="px-3 pb-1 pt-1.5 text-xs font-semibold text-ink-500 dark:text-ink-400">{label}</div>
      ))}
      <ul id={id} hidden={!open} aria-labelledby={label && !group.closed ? `${id}-label` : undefined} aria-label={group.closed ? label : undefined} className="space-y-0.5">
        {group.items.map((i) => <li key={i.to}><NavItem to={i.to} icon={i.icon} end={i.end}>{i.label}</NavItem></li>)}
      </ul>
    </div>
  );
}

function NavItem({ to, icon, end, children }: { to: string; icon?: string; end?: boolean; children: React.ReactNode }): JSX.Element {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex min-h-11 items-center gap-2.5 rounded-md px-3 py-2 transition-colors md:min-h-[1.875rem] md:py-0.5 ${
          isActive
            ? 'bg-accent/10 font-medium text-accent dark:bg-accent/20'
            : 'text-ink-600 hover:bg-ink-50 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-ink-100'
        }`
      }
    >
      <NavIcon name={icon} />
      <span className="min-w-0 truncate">{children}</span>
    </NavLink>
  );
}
