import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { MessageSquare } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { logoToneClass, useBranding } from '../lib/branding';
import { Api, type WireAudience } from '../lib/api';
import { NavIcon } from './NavIcon';
import { FeedbackDialog } from './FeedbackDialog';
import { canSee, isFocused, useNavPolicy } from '../lib/nav-policy';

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
      if (wasOpen.current) hamburger.current?.focus();
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    closeButton.current?.focus();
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
  const focused = isFocused(useNavPolicy(), roles);
  const visibleModules = modules
    .filter((m) => isVisibleTo(m.defaultAudience, isAdmin) && canSee(m.defaultAudience, roles))
    .map((m) => ({
      ...m,
      pages: m.pages.filter((p) =>
        isVisibleTo(p.audience ?? m.defaultAudience, isAdmin) && canSee(p.audience ?? m.defaultAudience, roles),
      ),
    }));

  return (
    <div className="flex h-full min-h-dvh bg-ink-50 text-ink-900 dark:bg-ink-950 dark:text-ink-100">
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
                railOpen ? 'w-60' : 'w-0 border-r-0'
              }`
        }
      >
        {/* Fixed inner width so labels don't reflow while the rail animates. */}
        <div className="flex min-h-full w-60 flex-col">
        <div
          className={
            branding?.headerBackground === 'dark'
              ? 'border-b border-ink-800 bg-ink-900 px-5 py-4 text-ink-50'
              : branding?.headerBackground === 'light'
                ? 'border-b border-ink-200 bg-white px-5 py-4 text-ink-900'
                : 'border-b border-ink-200 px-5 py-4 dark:border-ink-800'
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
          {branding?.logoUrl && (
            <img
              src={branding.logoUrl}
              alt={branding.businessName}
              // Monochrome logos flip with the theme so they always contrast with the header background.
              className={`mb-2 h-8 w-auto ${logoToneClass(branding.logoTone)}`}
            />
          )}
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
        <nav className="flex flex-1 flex-col gap-0.5 p-3 text-sm">
          {!focused && <NavItem to="/dashboard" icon="layout-dashboard">Dashboard</NavItem>}
          {!focused && <NavItem to="/agents" icon="bot">Agents</NavItem>}
          {/* Connectors/Providers are an admin-only area — all writes there are
              requireRole('admin')-gated server-side, so hide the nav entry from
              non-admins (the route is guarded too). */}
          {isAdmin && <NavItem to="/connectors" icon="plug">Connectors</NavItem>}
          {visibleModules.length > 0 && !focused && <SidebarLabel>Modules</SidebarLabel>}
          {visibleModules.map((m) =>
            m.pages.length === 0 ? (
              <NavItem key={m.slug} to={`/modules/${m.slug}`} icon="briefcase">
                {m.displayName}
              </NavItem>
            ) : (
              m.pages
                .filter((p) => p.navLabel)
                .map((p) => (
                  <NavItem
                    key={`${m.slug}-${p.path}`}
                    to={`/modules/${m.slug}${p.path ? '/' + p.path : ''}`}
                    icon={p.navIcon}
                    // A module's index page is a prefix of its other pages; match it exactly.
                    end={!p.path}
                  >
                    {p.navLabel}
                  </NavItem>
                ))
            ),
          )}
          {!focused && <SidebarLabel>Operator</SidebarLabel>}
          {isAdmin && <NavItem to="/status" icon="activity">Status</NavItem>}
          {isAdmin && <NavItem to="/logs" icon="file-text">Logs</NavItem>}
          {isAdmin && <NavItem to="/feedback" icon="inbox">Feedback</NavItem>}
          {!focused && <NavItem to="/audit" icon="scroll-text">Audit log</NavItem>}
          {isAdmin && <NavItem to="/modules-admin" icon="boxes">Modules</NavItem>}
          {isAdmin && <NavItem to="/users" icon="user-cog">Users</NavItem>}
          <NavItem to="/settings" icon="user-circle">{isAdmin ? 'Account & system' : 'Account'}</NavItem>
        </nav>
        {/* Feedback is for everyone signed in, focused users included. */}
        <div className="border-t border-ink-200 p-3 text-sm dark:border-ink-800">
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
        <div className="border-t border-ink-200 px-5 py-4 text-xs text-ink-500 dark:border-ink-800 dark:text-ink-400">
          <div className="truncate font-mono">{user?.email ?? '—'}</div>
          <div className="mt-2 flex items-center justify-between gap-2">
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
              <span className="font-mono text-[11px] text-ink-400 dark:text-ink-500" title="Running version">
                v{version}
              </span>
            )}
          </div>
        </div>
        </div>
      </aside>
      <main ref={mainRef} className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-ink-200 bg-white/80 px-4 py-3 backdrop-blur dark:border-ink-800 dark:bg-ink-900/80">
          <button
            ref={hamburger}
            type="button"
            onClick={() => (narrow ? setDrawerOpen((o) => !o) : setRailOpen((o) => !o))}
            aria-label={navOpen ? 'Collapse menu' : 'Open menu'}
            aria-expanded={navOpen}
            aria-controls={NAV_ID}
            className="flex h-11 w-11 items-center justify-center rounded-md md:h-auto md:w-auto md:p-2 text-ink-600 transition-colors hover:bg-ink-100 hover:text-ink-900 dark:text-ink-300 dark:hover:bg-ink-800 dark:hover:text-ink-100"
          >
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
        <div className="flex-1 overflow-y-auto">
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
          (feedbackButton.current ?? hamburger.current)?.focus();
        }}
      />
    </div>
  );
}

function NavItem({ to, icon, end, children }: { to: string; icon?: string; end?: boolean; children: React.ReactNode }): JSX.Element {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex min-h-11 items-center gap-2.5 rounded-md px-3 py-2 transition-colors md:min-h-0 ${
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

function SidebarLabel({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <div className="mt-4 px-3 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-wider text-ink-400 dark:text-ink-500">
      {children}
    </div>
  );
}
