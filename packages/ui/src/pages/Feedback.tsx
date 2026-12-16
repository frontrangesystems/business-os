import { useCallback, useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Api,
  type FeedbackItem,
  type FeedbackKind,
  type FeedbackStatus,
} from '../lib/api';
import { feedbackContract } from '@frontrangesystems/business-os-api-contract';
import { apiErrorMessage } from '../lib/api-errors';
import { useToast } from '../lib/toast';
import { PageHeader } from '../components/PageHeader';

const STATUS_LABEL: Record<FeedbackStatus, string> = {
  new: 'New',
  planned: 'Planned',
  doing: 'In progress',
  done: 'Done',
  wont: "Won't do",
};
const STATUSES = Object.keys(STATUS_LABEL) as FeedbackStatus[];
const NOTE_MAX = feedbackContract.FEEDBACK_NOTE_MAX;
/** Longer messages start clamped, with a Show more toggle. */
const LONG_MESSAGE = 280;

/**
 * Feedback: problems and ideas people sent from the Feedback item in the
 * sidebar, newest first (max 500). An admin triages each one: a status and an
 * optional note. Admin only: the route is RequireAdmin-gated and the server
 * requires the admin role on /api/feedback.
 */
export function Feedback(): JSX.Element {
  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<FeedbackStatus | ''>('');
  const [kind, setKind] = useState<FeedbackKind | ''>('');

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const r = await Api.listFeedback({ status: status || undefined, kind: kind || undefined });
      setItems(r.items);
    } catch {
      setError('Could not load feedback. Check your connection and press Refresh.');
    } finally {
      setLoading(false);
    }
  }, [status, kind]);

  useEffect(() => {
    void load();
  }, [load]);

  const replace = (next: FeedbackItem): void => {
    setItems((prev) => prev?.map((i) => (i.id === next.id ? next : i)) ?? prev);
  };

  const filtered = status !== '' || kind !== '';

  return (
    <div>
      <PageHeader
        title="Feedback"
        description="Problems and ideas people sent from the app. Set a status as you work through them; notes are for admins only."
      />
      <div className="space-y-4 p-4 sm:p-6 md:p-8">
        <div className="card grid grid-cols-2 items-end gap-3 p-4 sm:flex sm:flex-wrap">
          <div>
            <label className="label" htmlFor="feedback-status">Status</label>
            <select
              id="feedback-status"
              className="input min-h-11 md:min-h-0"
              value={status}
              onChange={(e) => setStatus(e.target.value as FeedbackStatus | '')}
            >
              <option value="">Any status</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{STATUS_LABEL[s]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="feedback-kind">Kind</label>
            <select
              id="feedback-kind"
              className="input min-h-11 md:min-h-0"
              value={kind}
              onChange={(e) => setKind(e.target.value as FeedbackKind | '')}
            >
              <option value="">Problems and ideas</option>
              <option value="problem">Problems</option>
              <option value="idea">Ideas</option>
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

        {!items ? (
          !error && (
            <div className="text-sm text-ink-500 dark:text-ink-400" aria-live="polite">
              Loading…
            </div>
          )
        ) : items.length === 0 ? (
          <div className="card p-10 text-center text-sm text-ink-500 dark:text-ink-400">
            <p>
              {filtered
                ? 'Nothing matches these filters.'
                : 'No feedback yet. People send it from Send feedback in the sidebar.'}
            </p>
            {filtered && (
              <button
                type="button"
                className="btn-secondary mt-4 min-h-11 md:min-h-0"
                onClick={() => {
                  setStatus('');
                  setKind('');
                }}
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div
            aria-busy={loading}
            className={`space-y-3 transition-opacity motion-reduce:transition-none ${loading ? 'opacity-60' : ''}`}
          >
            {/* Desktop: a table. */}
            <div className="card hidden overflow-hidden md:block">
              <table className="w-full table-fixed text-sm">
                <thead className="bg-ink-50 text-[11px] uppercase tracking-wider text-ink-500 dark:bg-ink-800/60 dark:text-ink-400">
                  <tr>
                    <th className="w-40 px-4 py-2.5 text-left font-medium">When</th>
                    <th className="w-48 px-4 py-2.5 text-left font-medium">From</th>
                    <th className="px-4 py-2.5 text-left font-medium">Feedback</th>
                    <th className="w-40 px-4 py-2.5 text-left font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-ink-100 dark:divide-ink-800">
                  {items.map((item) => (
                    <tr key={item.id} className="align-top">
                      <td className="px-4 py-3 font-mono text-xs text-ink-500 dark:text-ink-400">
                        {formatTime(item.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-xs">
                        <Sender item={item} />
                      </td>
                      <td className="px-4 py-3">
                        <Body item={item} onChange={replace} />
                      </td>
                      <td className="px-4 py-3">
                        <StatusSelect item={item} onChange={replace} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Phone: one card per item. */}
            <ul className="space-y-3 md:hidden">
              {items.map((item) => (
                <li key={item.id} className="card space-y-3 p-4">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span className="font-mono text-ink-500 dark:text-ink-400">{formatTime(item.createdAt)}</span>
                  </div>
                  <Body item={item} onChange={replace} />
                  <div className="text-xs">
                    <Sender item={item} />
                  </div>
                  <StatusSelect item={item} onChange={replace} />
                </li>
              ))}
            </ul>

            {items.length >= 500 && (
              <p className="text-center text-xs text-ink-500 dark:text-ink-400">
                Showing the newest 500. Filter by status or kind to see older items.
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
  });
}

function KindPill({ kind }: { kind: FeedbackKind }): JSX.Element {
  return kind === 'problem' ? <span className="pill-bad">Problem</span> : <span className="pill-ok">Idea</span>;
}

/** Who sent it, their current email when it differs from the label, and a link to their logs. */
function Sender({ item }: { item: FeedbackItem }): JSX.Element {
  return (
    <div className="min-w-0 space-y-0.5">
      <div className="break-words font-medium text-ink-900 dark:text-ink-100">{item.userLabel}</div>
      {item.userEmail && item.userEmail !== item.userLabel && (
        <div className="break-all font-mono text-ink-500 dark:text-ink-400">{item.userEmail}</div>
      )}
      {!item.userId && <div className="text-ink-500 dark:text-ink-400">User deleted</div>}
      {item.userId && (
        <Link
          to={`/logs?userId=${encodeURIComponent(item.userId)}`}
          className="-mx-1 inline-flex min-h-11 items-center px-1 font-medium text-accent transition-colors hover:text-accent-hover hover:underline md:min-h-0"
        >
          View logs
        </Link>
      )}
    </div>
  );
}

/** Kind, page, the message, and the admin note. */
function Body({ item, onChange }: { item: FeedbackItem; onChange: (next: FeedbackItem) => void }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const long = item.message.length > LONG_MESSAGE;
  const id = useId();
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        <KindPill kind={item.kind} />
        {/* Only an in-app path becomes a link; anything else (older rows, a
            hand-made request) shows as text, never as an href. */}
        {item.page && feedbackContract.isAppPath(item.page) ? (
          <Link
            to={item.page}
            className="inline-flex min-h-11 min-w-0 items-center font-mono text-accent transition-colors hover:text-accent-hover hover:underline md:min-h-0"
            title={item.page}
          >
            <span className="truncate">{item.page}</span>
          </Link>
        ) : item.page ? (
          <span className="min-w-0 truncate font-mono text-ink-500 dark:text-ink-400" title={item.page}>{item.page}</span>
        ) : (
          <span className="text-ink-500 dark:text-ink-400">No page</span>
        )}
        {item.detail?.version && (
          <span className="font-mono text-ink-500 dark:text-ink-400">v{item.detail.version}</span>
        )}
      </div>
      <p
        id={`${id}-message`}
        className={`whitespace-pre-wrap break-words text-ink-900 dark:text-ink-100 ${long && !expanded ? 'line-clamp-4' : ''}`}
      >
        {item.message}
      </p>
      {long && (
        <button
          type="button"
          className="-mx-1 inline-flex min-h-11 items-center px-1 text-xs font-medium text-accent transition-colors hover:text-accent-hover hover:underline md:min-h-0"
          aria-expanded={expanded}
          aria-controls={`${id}-message`}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
      <NoteEditor item={item} onChange={onChange} />
    </div>
  );
}

function StatusSelect({ item, onChange }: { item: FeedbackItem; onChange: (next: FeedbackItem) => void }): JSX.Element {
  const { toast } = useToast();
  const [saving, setSaving] = useState(false);
  const id = useId();
  return (
    <div>
      <label className="sr-only" htmlFor={id}>Status</label>
      <select
        id={id}
        className="input min-h-11 md:min-h-0"
        value={item.status}
        disabled={saving}
        onChange={async (e) => {
          const next = e.target.value as FeedbackStatus;
          setSaving(true);
          try {
            const r = await Api.updateFeedback(item.id, { status: next });
            onChange(r.item);
          } catch (err: unknown) {
            toast.error(apiErrorMessage(err, 'Could not change the status.'));
          } finally {
            setSaving(false);
          }
        }}
      >
        {STATUSES.map((s) => (
          <option key={s} value={s}>{STATUS_LABEL[s]}</option>
        ))}
      </select>
    </div>
  );
}

/** The admin's note: shown when set, edited in place. Saving an empty note clears it. */
function NoteEditor({ item, onChange }: { item: FeedbackItem; onChange: (next: FeedbackItem) => void }): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  const start = (): void => {
    setDraft(item.adminNote ?? '');
    setError(null);
    setEditing(true);
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      const r = await Api.updateFeedback(item.id, { adminNote: draft.trim() || null });
      onChange(r.item);
      setEditing(false);
    } catch (e: unknown) {
      setError(apiErrorMessage(e, 'Could not save the note.'));
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!saving) void save();
        }}
      >
        <label className="label" htmlFor={id}>Note</label>
        <textarea
          id={id}
          className="input resize-y text-base md:text-sm"
          rows={3}
          maxLength={NOTE_MAX}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              setEditing(false);
            }
          }}
          autoFocus
        />
        {error && (
          <div role="alert" className="rounded notice-bad px-3 py-2 text-sm">
            {error}
          </div>
        )}
        <div className="flex gap-2">
          <button type="submit" className="btn-primary min-h-11 text-xs md:min-h-0" disabled={saving}>
            {saving ? 'Saving…' : 'Save note'}
          </button>
          <button
            type="button"
            className="btn-secondary min-h-11 text-xs md:min-h-0"
            disabled={saving}
            onClick={() => setEditing(false)}
          >
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return item.adminNote ? (
    <div className="rounded-md bg-ink-50 px-3 py-2 text-xs dark:bg-ink-800/60">
      <div className="flex items-start justify-between gap-2">
        <span className="font-medium uppercase tracking-wide text-ink-500 dark:text-ink-400">Note</span>
        <button
          type="button"
          className="-my-2 -mr-1 inline-flex min-h-11 items-center px-1 font-medium text-accent transition-colors hover:text-accent-hover hover:underline md:my-0 md:min-h-0"
          onClick={start}
        >
          Edit
        </button>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-ink-700 dark:text-ink-300">{item.adminNote}</p>
    </div>
  ) : (
    <button
      type="button"
      className="-mx-1 inline-flex min-h-11 items-center px-1 text-xs font-medium text-accent transition-colors hover:text-accent-hover hover:underline md:min-h-0"
      onClick={start}
    >
      Add a note
    </button>
  );
}
