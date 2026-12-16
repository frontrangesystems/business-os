import { useId, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useLocation } from 'react-router-dom';
import { Check } from 'lucide-react';
import { feedbackContract } from '@frontrangesystems/business-os-api-contract';
import { Api, ApiError, type FeedbackKind } from '../lib/api';
import { apiErrorMessage } from '../lib/api-errors';
import { useToast } from '../lib/toast';

const FEEDBACK_MAX = feedbackContract.FEEDBACK_MESSAGE_MAX;
/** The counter shows once the message is this close to the cap. */
const COUNTER_FROM = FEEDBACK_MAX - 500;

const KINDS: Array<{ value: FeedbackKind; label: string; prompt: string; placeholder: string }> = [
  {
    value: 'problem',
    label: "Something's wrong",
    prompt: 'What happened?',
    placeholder: 'What you did, what you expected, and what happened instead.',
  },
  {
    value: 'idea',
    label: 'An idea',
    prompt: "What's your idea?",
    placeholder: 'What would make this easier or better for you?',
  },
];

/**
 * The Feedback dialog: anyone signed in reports a problem or suggests
 * something. Sends the current page (path only) and the running version with
 * it. Controlled by the Shell, which owns the sidebar and top-bar triggers.
 * A draft survives closing the dialog; it clears only once sent.
 */
export function FeedbackDialog({
  open,
  onOpenChange,
  version,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  version: string | null;
  /** Where focus goes on close. Default: back to whatever had it when the dialog opened. */
  onCloseAutoFocus?: (e: Event) => void;
}): JSX.Element {
  const { toast } = useToast();
  const location = useLocation();
  const [kind, setKind] = useState<FeedbackKind>('problem');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const current = KINDS.find((k) => k.value === kind)!;
  const left = FEEDBACK_MAX - message.length;
  const canSend = message.trim().length > 0 && left >= 0 && !busy;

  const send = async (): Promise<void> => {
    if (!canSend) return;
    setBusy(true);
    setError(null);
    try {
      await Api.sendFeedback({
        kind,
        message: message.trim(),
        page: location.pathname,
        ...(version ? { version } : {}),
      });
      setMessage('');
      setKind('problem');
      onOpenChange(false);
      toast.success('Thanks. Your feedback was sent.');
    } catch (e: unknown) {
      setError(
        e instanceof ApiError && e.status === 429
          ? "You've sent a lot of feedback this hour. Please try again later."
          : apiErrorMessage(e, 'Could not send. Check your connection and try again.'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink-950/60 backdrop-blur-sm" />
        <Dialog.Content
          // Straight to the message box; the kind defaults to a problem.
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            textarea.current?.focus();
          }}
          onCloseAutoFocus={onCloseAutoFocus}
          className="card fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[min(calc(100vw-2rem),32rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto overscroll-contain p-5 focus:outline-none sm:p-6"
        >
          <Dialog.Title className="text-base font-semibold tracking-tight text-ink-900 dark:text-ink-100">
            Send feedback
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-ink-600 dark:text-ink-400">
            Tell us what went wrong or what would help. The page you're on is sent with it.
          </Dialog.Description>

          <form
            className="mt-4 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <fieldset>
              <legend className="label">Kind</legend>
              <div className="grid grid-cols-2 gap-2">
                {KINDS.map((k) => (
                  <label
                    key={k.value}
                    className={`flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-2 text-center text-sm font-medium transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent md:min-h-0 ${
                      kind === k.value
                        ? 'bg-accent/10 text-accent ring-2 ring-accent dark:bg-accent/20'
                        : 'text-ink-700 ring-1 ring-ink-200 hover:bg-ink-50 dark:text-ink-200 dark:ring-ink-700 dark:hover:bg-ink-800'
                    }`}
                  >
                    <input
                      type="radio"
                      name={`${id}-kind`}
                      value={k.value}
                      checked={kind === k.value}
                      onChange={() => setKind(k.value)}
                      className="sr-only"
                    />
                    {/* Selected is shown by the check and the heavier ring, not color alone. */}
                    {kind === k.value && <Check className="size-4 shrink-0" strokeWidth={2.25} aria-hidden="true" />}
                    {k.label}
                  </label>
                ))}
              </div>
            </fieldset>

            <div>
              <label className="label" htmlFor={`${id}-message`}>
                {current.prompt}
              </label>
              <textarea
                ref={textarea}
                id={`${id}-message`}
                className="input min-h-32 resize-y text-base md:text-sm"
                rows={5}
                required
                maxLength={FEEDBACK_MAX}
                placeholder={current.placeholder}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  // Cmd/Ctrl+Enter sends, like most message boxes.
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void send();
                  }
                }}
                aria-describedby={message.length >= COUNTER_FROM ? `${id}-count` : undefined}
              />
              {message.length >= COUNTER_FROM && (
                <p
                  id={`${id}-count`}
                  aria-live="polite"
                  className={`mt-1 text-right text-xs tabular-nums ${left <= 0 ? 'text-bad-ink' : 'text-ink-500 dark:text-ink-400'}`}
                >
                  {left === 1 ? '1 character left' : `${left} characters left`}
                </p>
              )}
            </div>

            {error && (
              <div role="alert" className="rounded notice-bad px-3 py-2 text-sm">
                {error}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <button type="button" className="btn-secondary min-h-11 md:min-h-0" disabled={busy}>
                  Cancel
                </button>
              </Dialog.Close>
              <button type="submit" className="btn-primary min-h-11 md:min-h-0" disabled={!canSend}>
                {busy ? 'Sending…' : 'Send'}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
