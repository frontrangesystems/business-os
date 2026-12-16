import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import {
  Api,
  type LogEntry,
  type LogLevel,
  type LogSince,
  type LogSource,
  type ManagedUser,
} from '../lib/api';
import { PageHeader } from '../components/PageHeader';

const SOURCE_LABEL: Record<LogSource, string> = {
  server: 'Server',
  browser: 'Browser',
  agent: 'Agent',
};

/**
 * Logs — what broke. Server 5xx responses, errors reported by the browser, and
 * failed or stuck agent runs, newest first (max 500). Admin only: the route is
 * RequireAdmin-gated and the server requires the admin role on /api/logs.
 */
export function Logs(): JSX.Element {
  const [entries, setEntries] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [since, setSince] = useState<LogSince>('24h');
  // ?source=agent (linked from Status when runs failed) preselects the filter.
  const [params] = useSearchParams();
  const [source, setSource] = useState<LogSource | 'all'>(() => {
    const s = params.get('source');
    return s === 'server' || s === 'browser' || s === 'agent' ? s : 'all';
  });
  const [level, setLevel] = useState<LogLevel | ''>('');
  // ?userId= (linked from the Feedback page) preselects the user filter.
  const [userId, setUserId] = useState(() => {
    const u = params.get('userId') ?? '';
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(u) ? u : '';
  });
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    Api.listUsers()
      .then((r) => setUsers(r.users))
      .catch(() => {
        /* non-fatal — the user filter just lists nobody */
      });
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const r = await Api.listLogs({
        since,
        source,
        level: level || undefined,
        userId: userId || undefined,
      });
      setEntries(r.entries);
    } catch {
      setError('Could not load the logs. Check your connection and press Refresh.');
    } finally {
      setLoading(false);
    }
  }, [since, source, level, userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = since !== '24h' || source !== 'all' || level !== '' || userId !== '';
  const clearFilters = (): void => {
    setSince('24h');
    setSource('all');
    setLevel('');
    setUserId('');
  };

  const toggle = (id: string): void => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div>
      <PageHeader
        title="Logs"
        description="What broke: server errors, errors in people's browsers, and failed or stuck agent runs. Kept for 30 days."
      />
      <div className="space-y-4 p-4 sm:p-6 md:p-8">
        <div className="card grid grid-cols-2 items-end gap-3 p-4 sm:flex sm:flex-wrap">
          <div>
            <label className="label" htmlFor="logs-since">Since</label>
            <select
              id="logs-since"
              className="input min-h-11 md:min-h-0"
              value={since}
              onChange={(e) => setSince(e.target.value as LogSince)}
            >
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="30d">Last 30 days</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="logs-source">Source</label>
            <select
              id="logs-source"
              className="input min-h-11 md:min-h-0"
              value={source}
              onChange={(e) => setSource(e.target.value as LogSource | 'all')}
            >
              <option value="all">All sources</option>
              <option value="server">Server</option>
              <option value="browser">Browser</option>
              <option value="agent">Agent</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="logs-level">Level</label>
            <select
              id="logs-level"
              className="input min-h-11 md:min-h-0"
              value={level}
              onChange={(e) => setLevel(e.target.value as LogLevel | '')}
            >
              <option value="">Any level</option>
              <option value="error">Error</option>
              <option value="warn">Warning</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="logs-user">User</label>
            <select
              id="logs-user"
              className="input min-h-11 sm:w-56 md:min-h-0"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            >
              <option value="">Anyone</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.email}
                </option>
              ))}
            </select>
          </div>
          <div className="hidden grow sm:block" />
          <button
            type="button"
            className="btn-secondary col-span-2 min-h-11 sm:col-span-1 sm:min-h-0"
            onClick={() => void load()}
            disabled={loading}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        {error && (
          <div role="alert" className="rounded-lg notice-bad p-4 text-sm">
            {error}
          </div>
        )}

        {!entries ? (
          !error && (
            <div className="text-sm text-ink-500 dark:text-ink-400" aria-live="polite">
              Loading…
            </div>
          )
        ) : entries.length === 0 ? (
          <div className="card p-10 text-center text-sm text-ink-500 dark:text-ink-400">
            <p>Nothing broke in this window.{filtered && ' Try a longer time range or clear the filters.'}</p>
            {filtered && (
              <button type="button" className="btn-secondary mt-4 min-h-11 md:min-h-0" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div
            aria-busy={loading}
            className={`space-y-3 transition-opacity motion-reduce:transition-none ${loading ? 'opacity-60' : ''}`}
          >
            {/* Desktop: one table row per entry; the detail opens beneath it. */}
            <div className="card hidden overflow-hidden md:block">
              <table className="w-full table-fixed text-sm">
                <thead className="bg-ink-50 text-[11px] uppercase tracking-wider text-ink-500 dark:bg-ink-800/60 dark:text-ink-400">
                  <tr>
                    <th className="w-44 px-4 py-2.5 text-left font-medium">Time</th>
                    <th className="w-24 px-4 py-2.5 text-left font-medium">Source</th>
                    <th className="w-24 px-4 py-2.5 text-left font-medium">Level</th>
                    <th className="w-44 px-4 py-2.5 text-left font-medium">User</th>
                    <th className="w-48 px-4 py-2.5 text-left font-medium">Route / page</th>
                    <th className="w-16 px-4 py-2.5 text-left font-medium">Status</th>
                    <th className="px-4 py-2.5 text-left font-medium">Message</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
                  {entries.map((e) => {
                    const isOpen = open.has(e.id);
                    return (
                      <Fragment key={e.id}>
                        <tr
                          className="cursor-pointer align-top transition-colors hover:bg-ink-50 dark:hover:bg-ink-800/50"
                          onClick={() => toggle(e.id)}
                        >
                          <td className="px-4 py-2.5 font-mono text-xs text-ink-500 dark:text-ink-400">
                            {formatTime(e.at)}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className="pill-muted">{SOURCE_LABEL[e.source]}</span>
                          </td>
                          <td className="px-4 py-2.5">
                            <LevelPill level={e.level} />
                          </td>
                          <td className="truncate px-4 py-2.5 text-xs text-ink-700 dark:text-ink-300">
                            <UserCell entry={e} />
                          </td>
                          <td className="truncate px-4 py-2.5 font-mono text-xs text-ink-700 dark:text-ink-300" title={e.url ?? undefined}>
                            {e.method && <span className="text-ink-500 dark:text-ink-400">{e.method} </span>}
                            {e.url ?? '—'}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-ink-700 dark:text-ink-300">
                            {e.status ?? '—'}
                          </td>
                          <td className="px-4 py-2.5">
                            <button
                              type="button"
                              className="flex w-full min-w-0 items-start gap-1.5 text-left text-ink-900 dark:text-ink-100"
                              aria-expanded={isOpen}
                              aria-controls={`log-detail-${e.id}`}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                toggle(e.id);
                              }}
                            >
                              <Chevron open={isOpen} />
                              <span className={isOpen ? 'min-w-0 break-words' : 'min-w-0 truncate'}>{e.message}</span>
                            </button>
                          </td>
                        </tr>
                        {isOpen && (
                          <tr id={`log-detail-${e.id}`} className="bg-ink-50 dark:bg-ink-800/40">
                            <td colSpan={7} className="px-4 py-4">
                              <LogDetail entry={e} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Phone: one card per entry; tap to open the detail. */}
            <ul className="space-y-3 md:hidden">
              {entries.map((e) => {
                const isOpen = open.has(e.id);
                return (
                  <li key={e.id} className="card overflow-hidden">
                    <button
                      type="button"
                      className="block w-full p-4 text-left"
                      aria-expanded={isOpen}
                      aria-controls={`log-card-${e.id}`}
                      onClick={() => toggle(e.id)}
                    >
                      <span className="flex flex-wrap items-center gap-1.5">
                        <LevelPill level={e.level} />
                        <span className="pill-muted">{SOURCE_LABEL[e.source]}</span>
                        {e.status !== null && (
                          <span className="font-mono text-xs tabular-nums text-ink-500 dark:text-ink-400">{e.status}</span>
                        )}
                        <span className="ml-auto font-mono text-xs text-ink-500 dark:text-ink-400">{formatTime(e.at)}</span>
                      </span>
                      <span className="mt-2 flex items-start gap-1.5 text-sm text-ink-900 dark:text-ink-100">
                        <Chevron open={isOpen} />
                        <span className={isOpen ? 'min-w-0 break-words' : 'line-clamp-2 min-w-0 break-words'}>{e.message}</span>
                      </span>
                      <span className="mt-1.5 block truncate font-mono text-xs text-ink-500 dark:text-ink-400">
                        {e.method && `${e.method} `}
                        {e.url ?? '—'}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-ink-500 dark:text-ink-400">
                        <UserCell entry={e} />
                      </span>
                    </button>
                    {isOpen && (
                      <div id={`log-card-${e.id}`} className="border-t border-ink-100 bg-ink-50 p-4 dark:border-ink-800 dark:bg-ink-800/40">
                        <LogDetail entry={e} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>

            {entries.length >= 500 && (
              <p className="text-center text-xs text-ink-500 dark:text-ink-400">
                Showing the newest 500. Narrow the filters to see older entries.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function formatTime(at: string): string {
  return new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}

function Chevron({ open }: { open: boolean }): JSX.Element {
  return (
    <ChevronRight
      className={`mt-0.5 size-4 shrink-0 text-ink-400 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
      aria-hidden="true"
    />
  );
}

function LevelPill({ level }: { level: LogLevel }): JSX.Element {
  return level === 'error' ? <span className="pill-bad">Error</span> : <span className="pill-warn">Warning</span>;
}

function UserCell({ entry }: { entry: LogEntry }): JSX.Element {
  if (entry.userEmail) return <span className="font-mono">{entry.userEmail}</span>;
  if (entry.userId) return <span className="font-mono">{entry.userId.slice(0, 8)}</span>;
  return <span className="text-ink-500 dark:text-ink-400">{entry.source === 'agent' ? 'scheduled' : 'signed out'}</span>;
}

/** Everything known about one entry; the stack wraps instead of scrolling sideways. */
function LogDetail({ entry }: { entry: LogEntry }): JSX.Element {
  const { stack, ...rest } = entry.detail ?? {};
  const runId = entry.source === 'agent' && typeof rest.runId === 'string' ? rest.runId : null;
  // [React key, label, value]. Detail keys are prefixed so one named like a
  // built-in label ("status", "user") can't collide with it.
  const fields: Array<[string, string, unknown]> = [
    ['when', 'When', new Date(entry.at).toLocaleString()],
    ['requestId', 'Request id', entry.source === 'agent' ? null : entry.requestId],
    ['request', 'Request', entry.method || entry.url ? `${entry.method ?? ''} ${entry.url ?? ''}`.trim() : null],
    ['status', 'Status', entry.status],
    ['user', 'User', entry.userEmail ?? entry.userId],
    ...Object.entries(rest).map(([k, v]): [string, string, unknown] => [`detail:${k}`, humanize(k), v]),
  ];
  return (
    <div className="space-y-3 text-sm">
      <p className="break-words text-ink-900 dark:text-ink-100">{entry.message}</p>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[minmax(110px,160px)_1fr]">
        {fields
          .filter(([, , v]) => v !== null && v !== undefined && v !== '')
          .map(([key, label, v]) => (
            <div key={key} className="contents">
              <dt className="text-xs text-ink-500 dark:text-ink-400">{label}</dt>
              <dd className="mb-1.5 min-w-0 whitespace-pre-wrap break-words font-mono text-xs text-ink-700 sm:mb-0 dark:text-ink-300">
                {typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v)}
              </dd>
            </div>
          ))}
      </dl>
      {runId && (
        <Link
          to={`/runs/${runId}`}
          className="inline-block text-xs font-medium text-accent transition-colors hover:text-accent-hover hover:underline"
        >
          Open the run →
        </Link>
      )}
      {typeof stack === 'string' && stack && (
        <div>
          <div className="label">Stack</div>
          <pre className="card max-h-80 overflow-y-auto whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed text-ink-700 shadow-none dark:text-ink-300">
            {stack}
          </pre>
        </div>
      )}
    </div>
  );
}

function humanize(key: string): string {
  const spaced = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
