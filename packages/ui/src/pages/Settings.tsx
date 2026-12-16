import { useEffect, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { Api, ApiError, type SystemEmailSettings, type TotpEnrollResponse, type Theme } from '../lib/api';

export function Settings(): JSX.Element {
  const { state, refresh } = useAuth();
  const email = state.kind === 'authenticated' ? state.user.email : '—';
  const enrolled = state.kind === 'authenticated' && state.totpEnrolled;
  const isAdmin = state.kind === 'authenticated' && state.user.roles.includes('admin');

  return (
    <div>
      <PageHeader
        title={isAdmin ? 'Account & system' : 'Account'}
        description={
          isAdmin
            ? 'Your account, plus the install-wide integrations, system email and feedback emails only admins change.'
            : 'Your account settings for the operator console.'
        }
      />
      <div className="mx-auto max-w-3xl space-y-6 p-6 sm:p-8">
        <section className="card p-6">
          <h2 className="section-heading mb-3">Account</h2>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-ink-500 dark:text-ink-400">Email</dt>
            <dd className="font-mono text-ink-800 dark:text-ink-200">{email}</dd>
          </dl>
        </section>

        <section className="card p-6">
          <h2 className="section-heading mb-1">Appearance</h2>
          <p className="mb-4 text-sm text-ink-600 dark:text-ink-400">
            Pick a theme. <em>System</em> follows your OS setting and updates automatically
            when you toggle dark mode at the OS level.
          </p>
          <ThemePicker />
        </section>

        <section className="card p-6">
          <h2 className="section-heading mb-3">Two-factor authentication</h2>
          {enrolled ? (
            <DisableTotp onChange={refresh} />
          ) : (
            <EnrollTotp onChange={refresh} />
          )}
        </section>

        {isAdmin && (
          <section className="card p-6">
            <h2 className="section-heading mb-1">Platform integrations</h2>
            <p className="mb-4 text-sm text-ink-600 dark:text-ink-400">
              API keys for platform-level integrations. These keys are encrypted at rest and
              used by the framework when operators connect external accounts (e.g. Gmail via
              Composio). Each client install has its own Composio account and key.
            </p>
            <ComposioApiKeySection />
          </section>
        )}

        {isAdmin && (
          <section className="card p-6">
            <h2 className="section-heading mb-1">System email</h2>
            <p className="mb-4 text-sm text-ink-600 dark:text-ink-400">
              Invites and password resets go out through Resend. Changes take effect on the next
              email; no restart or redeploy.
            </p>
            <SystemEmailSection />
          </section>
        )}

        {isAdmin && (
          <section className="card p-6">
            <h2 className="section-heading mb-1">Feedback emails</h2>
            <p className="mb-4 text-sm text-ink-600 dark:text-ink-400">
              When someone uses Send feedback, an email about it goes to this address through system
              email (so it needs the Resend key above). Leave it empty to only see feedback on the
              Feedback page.
            </p>
            <FeedbackNotifySection />
          </section>
        )}
      </div>
    </div>
  );
}

const THEME_OPTIONS: Array<{ value: Theme; label: string; hint: string; preview: JSX.Element }> = [
  {
    value: 'light',
    label: 'Light',
    hint: 'Always light, regardless of OS',
    preview: (
      <div className="h-12 w-full rounded border border-ink-200 bg-white">
        <div className="h-3 w-full rounded-t border-b border-ink-100 bg-ink-50" />
        <div className="mx-2 mt-1 h-1.5 w-2/3 rounded bg-ink-200" />
        <div className="mx-2 mt-1 h-1.5 w-1/2 rounded bg-ink-100" />
      </div>
    ),
  },
  {
    value: 'dark',
    label: 'Dark',
    hint: 'Always dark, regardless of OS',
    preview: (
      <div className="h-12 w-full rounded border border-ink-700 bg-ink-900">
        <div className="h-3 w-full rounded-t border-b border-ink-800 bg-ink-800" />
        <div className="mx-2 mt-1 h-1.5 w-2/3 rounded bg-ink-700" />
        <div className="mx-2 mt-1 h-1.5 w-1/2 rounded bg-ink-800" />
      </div>
    ),
  },
  {
    value: 'system',
    label: 'System',
    hint: 'Match the OS preference',
    preview: (
      <div className="flex h-12 w-full overflow-hidden rounded border border-ink-300">
        <div className="w-1/2 bg-white">
          <div className="mx-1.5 mt-2 h-1.5 w-2/3 rounded bg-ink-200" />
          <div className="mx-1.5 mt-1 h-1.5 w-1/2 rounded bg-ink-100" />
        </div>
        <div className="w-1/2 bg-ink-900">
          <div className="mx-1.5 mt-2 h-1.5 w-2/3 rounded bg-ink-700" />
          <div className="mx-1.5 mt-1 h-1.5 w-1/2 rounded bg-ink-800" />
        </div>
      </div>
    ),
  },
];

function ThemePicker(): JSX.Element {
  const { preference, setPreference } = useTheme();
  const [busy, setBusy] = useState<Theme | null>(null);

  const choose = async (value: Theme) => {
    if (value === preference) return;
    setBusy(value);
    try {
      await setPreference(value);
    } finally {
      setBusy(null);
    }
  };

  return (
    <fieldset>
      <legend className="sr-only">Theme</legend>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {THEME_OPTIONS.map((opt) => {
          const selected = preference === opt.value;
          return (
            <label
              key={opt.value}
              className={`group relative flex cursor-pointer flex-col gap-2 rounded-lg border p-3 transition-colors ${
                selected
                  ? 'border-accent bg-accent/5 ring-1 ring-accent dark:bg-accent/10'
                  : 'border-ink-200 hover:border-ink-300 dark:border-ink-700 dark:hover:border-ink-600'
              }`}
            >
              <input
                type="radio"
                name="theme"
                value={opt.value}
                checked={selected}
                onChange={() => void choose(opt.value)}
                className="sr-only"
              />
              {opt.preview}
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm font-medium text-ink-900 dark:text-ink-100">
                  {opt.label}
                </span>
                {selected && <span className="pill-ok">on</span>}
                {busy === opt.value && !selected && (
                  <span className="text-xs text-ink-500">saving…</span>
                )}
              </div>
              <span className="text-xs text-ink-500 dark:text-ink-400">{opt.hint}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function EnrollTotp(props: { onChange: () => Promise<void> }): JSX.Element {
  const [stage, setStage] = useState<'idle' | 'enrolling' | 'confirming'>('idle');
  const [enrollment, setEnrollment] = useState<TotpEnrollResponse | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);

  const start = async (): Promise<void> => {
    setError(null);
    setStage('enrolling');
    try {
      const r = await Api.enrollTotp();
      setEnrollment(r);
      setStage('confirming');
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.message : 'enrollment failed');
      setStage('idle');
    }
  };

  const confirm = async (): Promise<void> => {
    setError(null);
    try {
      await Api.confirmTotp(code);
      await props.onChange();
      setEnrollment(null);
      setCode('');
      setStage('idle');
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.message : 'confirmation failed');
    }
  };

  if (stage === 'idle') {
    return (
      <div>
        <p className="mb-3 text-sm text-ink-600 dark:text-ink-400">
          TOTP is not enabled on your account. Enrolling adds a required second factor at
          login.
        </p>
        <button className="btn-primary" onClick={start}>
          Enroll two-factor
        </button>
        {error && <div className="mt-2 text-xs text-bad-ink">{error}</div>}
      </div>
    );
  }

  if (stage === 'enrolling' || !enrollment) {
    return <div className="text-sm text-ink-500 dark:text-ink-400">Generating secret…</div>;
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-ink-600 dark:text-ink-400">
          Paste the secret into your authenticator app (1Password, Authy, Google
          Authenticator, etc.), or copy the otpauth URI directly.
        </p>
      </div>
      <div className="rounded border border-ink-200 bg-ink-50 p-4 dark:border-ink-700 dark:bg-ink-900">
        <div className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-500 dark:text-ink-400">
          otpauth URI
        </div>
        <div className="break-all font-mono text-xs text-ink-700 dark:text-ink-300">{enrollment.otpauthUri}</div>
      </div>
      <div className="rounded border border-ink-200 bg-ink-50 p-4 dark:border-ink-700 dark:bg-ink-900">
        <div className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-500 dark:text-ink-400">
          Or enter manually
        </div>
        <div className="font-mono text-sm text-ink-700 dark:text-ink-300">{enrollment.secret}</div>
      </div>

      <div>
        <label className="label">Enter the current code from your app</label>
        <input
          className="input-mono w-32 tracking-widest"
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          autoComplete="one-time-code"
        />
      </div>

      {error && (
        <div className="rounded notice-bad px-3 py-2 text-sm">
          {error}
        </div>
      )}

      <div className="flex items-center gap-3">
        <button className="btn-primary" disabled={code.length !== 6} onClick={confirm}>
          Confirm
        </button>
        <button
          className="btn-secondary"
          onClick={() => {
            setEnrollment(null);
            setStage('idle');
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function DisableTotp(props: { onChange: () => Promise<void> }): JSX.Element {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const disable = async (): Promise<void> => {
    setError(null);
    setSubmitting(true);
    try {
      await Api.disableTotp(code);
      await props.onChange();
      setCode('');
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.message : 'disable failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm">
        <span className="pill-ok">enabled</span>
        <span className="text-ink-600 dark:text-ink-400">
          Login requires a second factor in addition to your password.
        </span>
      </div>
      <div>
        <label className="label">Enter your current code to disable</label>
        <input
          className="input-mono w-32 tracking-widest"
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          autoComplete="one-time-code"
        />
      </div>
      {error && (
        <div className="rounded notice-bad px-3 py-2 text-sm">
          {error}
        </div>
      )}
      <button
        className="btn-danger"
        disabled={code.length !== 6 || submitting}
        onClick={disable}
      >
        {submitting ? 'Disabling…' : 'Disable two-factor'}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Platform integrations
// ---------------------------------------------------------------------------

function ComposioApiKeySection(): JSX.Element {
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [showInput, setShowInput] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const load = async (): Promise<void> => {
    try {
      const r = await Api.getComposioSettings();
      setConfigured(r.configured);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  };

  useEffect(() => {
    void load();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async (): Promise<void> => {
    if (!apiKey.trim()) return;
    setError(null);
    setSaving(true);
    setSaved(false);
    try {
      await Api.setComposioApiKey(apiKey.trim());
      setApiKey('');
      setShowInput(false);
      setSaved(true);
      await load();
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="mb-1 text-sm font-medium text-ink-900 dark:text-ink-100">
          Composio API Key
        </div>
        <p className="mb-3 text-xs text-ink-500 dark:text-ink-400">
          Required for Gmail, Outlook, and other Composio-managed OAuth connectors. Obtain
          your key from the{' '}
          <a
            href="https://app.composio.dev/settings"
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-ink-700 dark:hover:text-ink-200"
          >
            Composio dashboard
          </a>
          .
        </p>
        <div className="flex items-center gap-2">
          {loadError && (
            <span className="text-xs text-bad-ink">Could not load status — refresh to retry.</span>
          )}
          {!loadError && configured === null && (
            <span className="text-xs text-ink-500 dark:text-ink-400">Loading…</span>
          )}
          {!loadError && configured === true && !showInput && (
            <>
              <span className="pill-ok">configured</span>
              <button
                className="btn-secondary text-xs"
                onClick={() => { setShowInput(true); setSaved(false); }}
              >
                Update key
              </button>
            </>
          )}
          {!loadError && configured === false && !showInput && (
            <>
              <span className="pill-bad">not configured</span>
              <button
                className="btn-primary text-xs"
                onClick={() => setShowInput(true)}
              >
                Set key
              </button>
            </>
          )}
          {saved && !showInput && (
            <span className="text-xs text-ok-ink">Saved successfully.</span>
          )}
        </div>
      </div>

      {showInput && (
        <div className="space-y-3">
          <div>
            <label className="label" htmlFor="composio-api-key">
              Paste your Composio API key
            </label>
            <input
              id="composio-api-key"
              type="password"
              className="input-mono w-full max-w-sm"
              placeholder="sk-…"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </div>
          {error && (
            <div className="rounded notice-bad px-3 py-2 text-sm">
              {error}
            </div>
          )}
          <div className="flex items-center gap-3">
            <button
              className="btn-primary"
              disabled={!apiKey.trim() || saving}
              onClick={save}
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              className="btn-secondary"
              onClick={() => { setShowInput(false); setApiKey(''); setError(null); }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// System email
// ---------------------------------------------------------------------------

const SOURCE_LABEL: Record<'db' | 'env' | 'default', string> = {
  db: 'saved here',
  env: 'from the server environment',
  default: 'framework default',
};

function errorText(e: unknown, fallback: string): string {
  if (e instanceof ApiError) {
    const hint = (e.body as { hint?: unknown } | undefined)?.hint;
    return typeof hint === 'string' ? hint : e.message;
  }
  return fallback;
}

type EmailAction = 'save' | 'remove-key' | 'reset-from' | 'test';

// Text-size buttons reach a 44px tap target on phones.
const SMALL_BTN = 'text-xs min-h-[44px] sm:min-h-0';

function SystemEmailSection(): JSX.Element {
  const [config, setConfig] = useState<SystemEmailSettings | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState<'key' | 'from' | null>(null);
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState<EmailAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = running !== null;

  const load = async (): Promise<void> => {
    try {
      setConfig(await Api.getSystemEmailSettings());
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const run = async (which: EmailAction, action: () => Promise<string>): Promise<void> => {
    setError(null);
    setNotice(null);
    setRunning(which);
    try {
      setNotice(await action());
      setEditing(null);
      setDraft('');
      await load();
    } catch (e: unknown) {
      setError(errorText(e, 'Something went wrong'));
    } finally {
      setRunning(null);
    }
  };

  const save = (): Promise<void> =>
    run('save', async () => {
      const value = draft.trim();
      await Api.setSystemEmailSettings(editing === 'key' ? { apiKey: value } : { fromAddress: value });
      return 'Saved.';
    });

  const startEdit = (which: 'key' | 'from'): void => {
    setEditing(which);
    setDraft(which === 'from' && config?.fromSource === 'db' ? config.fromAddress : '');
    setError(null);
    setNotice(null);
  };

  const cancelEdit = (): void => {
    setEditing(null);
    setDraft('');
    setError(null);
  };

  if (loadError) {
    return (
      <div className="flex items-center gap-3">
        <span className="text-xs text-bad-ink">Could not load the email settings.</span>
        <button className={`btn-secondary ${SMALL_BTN}`} onClick={() => void load()}>
          Retry
        </button>
      </div>
    );
  }
  if (!config) {
    return <span className="text-xs text-ink-500 dark:text-ink-400">Loading…</span>;
  }

  const editForm = (which: 'key' | 'from'): JSX.Element | null =>
    editing !== which ? null : (
      <form
        className="mt-3 space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim() && !busy) void save();
        }}
      >
        <div>
          <label className="label" htmlFor={`system-email-${which}`}>
            {which === 'key' ? 'Paste the Resend API key' : 'From address'}
          </label>
          <input
            id={`system-email-${which}`}
            type={which === 'key' ? 'password' : 'email'}
            className="input-mono w-full max-w-sm"
            placeholder={which === 'key' ? 're_…' : 'noreply@updates.example.com'}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            autoFocus
          />
        </div>
        {error && (
          <div role="alert" className="rounded notice-bad px-3 py-2 text-sm">
            {error}
          </div>
        )}
        <div className="flex items-center gap-3">
          <button type="submit" className="btn-primary" disabled={!draft.trim() || busy}>
            {running === 'save' ? 'Saving…' : 'Save'}
          </button>
          <button type="button" className="btn-secondary" onClick={cancelEdit}>
            Cancel
          </button>
        </div>
      </form>
    );

  return (
    <div className="space-y-5">
      <div>
        <div className="mb-1 text-sm font-medium text-ink-900 dark:text-ink-100">Resend API key</div>
        <div className="flex flex-wrap items-center gap-2">
          {config.keyConfigured ? (
            <span className="pill-ok">configured</span>
          ) : (
            <span className="pill-bad">not configured</span>
          )}
          {config.keySource && (
            <span className="text-xs text-ink-500 dark:text-ink-400">{SOURCE_LABEL[config.keySource]}</span>
          )}
          {editing !== 'key' && (
            <button
              className={`${config.keyConfigured ? 'btn-secondary' : 'btn-primary'} ${SMALL_BTN}`}
              disabled={busy}
              onClick={() => startEdit('key')}
            >
              {config.keySource === 'db' ? 'Replace key' : 'Set key'}
            </button>
          )}
          {config.keySource === 'db' && editing !== 'key' && (
            <ConfirmDialog
              title="Remove the saved key?"
              description="Invites and password resets will stop unless the server environment has its own Resend key."
              confirmLabel="Remove key"
              variant="danger"
              onConfirm={() =>
                run('remove-key', async () => {
                  await Api.setSystemEmailSettings({ apiKey: null });
                  return 'Saved key removed.';
                })
              }
            >
              <button className={`btn-secondary ${SMALL_BTN}`} disabled={busy}>
                {running === 'remove-key' ? 'Removing…' : 'Remove saved key'}
              </button>
            </ConfirmDialog>
          )}
        </div>
        {!config.keyConfigured && (
          <p className="mt-2 text-xs text-ink-500 dark:text-ink-400">
            Without a key, new users get no invite and Forgot password sends nothing.
          </p>
        )}
        {editForm('key')}
      </div>

      <div>
        <div className="mb-1 text-sm font-medium text-ink-900 dark:text-ink-100">From address</div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="break-all font-mono text-sm text-ink-800 dark:text-ink-200">{config.fromAddress}</span>
          <span className="text-xs text-ink-500 dark:text-ink-400">{SOURCE_LABEL[config.fromSource]}</span>
          {editing !== 'from' && (
            <button className={`btn-secondary ${SMALL_BTN}`} disabled={busy} onClick={() => startEdit('from')}>
              Change
            </button>
          )}
          {config.fromSource === 'db' && editing !== 'from' && (
            <button
              className={`btn-secondary ${SMALL_BTN}`}
              disabled={busy}
              onClick={() => void run('reset-from', async () => {
                await Api.setSystemEmailSettings({ fromAddress: null });
                return 'From address reset.';
              })}
            >
              {running === 'reset-from' ? 'Resetting…' : 'Reset'}
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-ink-500 dark:text-ink-400">
          Its domain must be verified in the Resend account the key belongs to.
        </p>
        {editForm('from')}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          className={`btn-secondary ${SMALL_BTN}`}
          disabled={busy || !config.keyConfigured}
          onClick={() => void run('test', async () => {
            const r = await Api.sendSystemTestEmail();
            return `Test email sent to ${r.sentTo}.`;
          })}
        >
          {running === 'test' ? 'Sending…' : 'Send test email to me'}
        </button>
        <span role="status" aria-live="polite" className="break-all text-xs">
          {notice && <span className="text-ok-ink">{notice}</span>}
        </span>
      </div>

      {error && !editing && (
        <div role="alert" className="rounded notice-bad px-3 py-2 text-sm">
          {error}
        </div>
      )}
    </div>
  );
}

/** Where new feedback is emailed. No default: empty means no email. */
function FeedbackNotifySection(): JSX.Element {
  const [saved, setSaved] = useState<string | null | undefined>(undefined);
  const [loadError, setLoadError] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState<'save' | 'clear' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const busy = running !== null;

  const load = async (): Promise<void> => {
    try {
      setSaved((await Api.getFeedbackSettings()).notifyEmail);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const run = async (which: 'save' | 'clear', notifyEmail: string | null, done: string): Promise<void> => {
    setError(null);
    setNotice(null);
    setRunning(which);
    try {
      await Api.setFeedbackSettings({ notifyEmail });
      setNotice(done);
      setEditing(false);
      setDraft('');
      await load();
    } catch (e: unknown) {
      setError(errorText(e, 'Something went wrong'));
    } finally {
      setRunning(null);
    }
  };

  if (loadError) {
    return (
      <div className="flex items-center gap-3">
        <span className="text-xs text-bad-ink">Could not load the feedback email setting.</span>
        <button className={`btn-secondary ${SMALL_BTN}`} onClick={() => void load()}>
          Retry
        </button>
      </div>
    );
  }
  if (saved === undefined) {
    return <span className="text-xs text-ink-500 dark:text-ink-400">Loading…</span>;
  }

  return (
    <div className="space-y-3">
      <div className="mb-1 text-sm font-medium text-ink-900 dark:text-ink-100">Send to</div>
      <div className="flex flex-wrap items-center gap-2">
        {saved ? (
          <span className="break-all font-mono text-sm text-ink-800 dark:text-ink-200">{saved}</span>
        ) : (
          <span className="pill-muted">not set</span>
        )}
        {!editing && (
          <button
            className={`btn-secondary ${SMALL_BTN}`}
            disabled={busy}
            onClick={() => {
              setDraft(saved ?? '');
              setEditing(true);
              setError(null);
              setNotice(null);
            }}
          >
            {saved ? 'Change' : 'Set address'}
          </button>
        )}
        {saved && !editing && (
          <button
            className={`btn-secondary ${SMALL_BTN}`}
            disabled={busy}
            onClick={() => void run('clear', null, 'Feedback emails turned off.')}
          >
            {running === 'clear' ? 'Turning off…' : 'Turn off'}
          </button>
        )}
      </div>
      {editing && (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim() && !busy) void run('save', draft.trim(), 'Saved.');
          }}
        >
          <div>
            <label className="label" htmlFor="feedback-notify-email">Email address</label>
            <input
              id="feedback-notify-email"
              type="email"
              className="input-mono w-full max-w-sm"
              placeholder="you@example.com"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              autoComplete="email"
              spellCheck={false}
              autoFocus
            />
          </div>
          <div className="flex items-center gap-3">
            <button type="submit" className="btn-primary min-h-11 md:min-h-0" disabled={!draft.trim() || busy}>
              {running === 'save' ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              className="btn-secondary min-h-11 md:min-h-0"
              onClick={() => {
                setEditing(false);
                setDraft('');
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && (
        <div role="alert" className="rounded notice-bad px-3 py-2 text-sm">
          {error}
        </div>
      )}
      <span role="status" aria-live="polite" className="block text-xs">
        {notice && <span className="text-ok-ink">{notice}</span>}
      </span>
    </div>
  );
}
