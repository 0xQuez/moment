'use client';

// Moment — ReportButton: the discreet `Report` action on `/board` cards and `/m/[id]` (design-spec §6).
//
// Text button with accessible name `Report {stamp}` that opens a native `<dialog>` modal only on
// intentional activation (native = focus trap + Escape + scrim). `Cancel` is focused first, Escape
// closes while idle, and dismissal is blocked while a report is in flight (the 10 s abort turns a
// hung request back into a failure). Nothing is confirmed until the server acknowledges it:
// `POST /api/moments/[id]/report` answers `{ reported, already_reported, hidden }` and never
// exposes report counts. On success the trigger reads `Reported` (or `Hidden after review` when
// the moment was auto-hidden at the threshold, in which case the caller drops the card or swaps
// the detail page to its unavailable state).

import { useCallback, useEffect, useRef, useState } from 'react';

import { codePointCount } from '@/lib/rhythm';

export const REPORT_SENT_COPY = 'Report sent.';
export const REPORT_DUPLICATE_COPY = 'You’ve already reported this moment.';
export const REPORT_FAILED_COPY = 'Report couldn’t be sent. Try again.';
export const REPORT_RATE_COPY = 'Too many reports. Try again later.';
export const REPORT_OVERLONG_COPY = 'Keep your reason to 140 characters or fewer.';

const REPORT_TIMEOUT_MS = 10000;
/** Mirrors `REPORT_REASON_MAX_CHARS` in `src/app/api/moments/[id]/report/route.ts`. */
const REPORT_REASON_MAX_CODE_POINTS = 140;

type SendState = 'idle' | 'sending' | 'failed' | 'rate' | 'overlong';

interface ReportResponse {
  reported?: boolean;
  already_reported?: boolean;
  hidden?: boolean;
}

export interface ReportButtonProps {
  momentId: string;
  /** `Moment #1,284, Dania Beach, 2:36 AM` — used for the accessible name only. */
  stamp: string;
  /** Called when the dialog opens (the board pauses replay while it is up). */
  onOpen?: () => void;
  /** Called when the server says the moment is now hidden (3 reports). */
  onHidden?: () => void;
}

export function ReportButton({ momentId, stamp, onOpen, onHidden }: ReportButtonProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [sendState, setSendState] = useState<SendState>('idle');
  const [sendError, setSendError] = useState('');
  const [outcome, setOutcome] = useState<'none' | 'reported' | 'hidden'>('none');
  const [announcement, setAnnouncement] = useState('');

  const sending = sendState === 'sending';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      cancelRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const closeDialog = useCallback(
    (restoreFocus = true) => {
      if (sending) return; // in-flight send blocks dismissal
      setOpen(false);
      if (restoreFocus) triggerRef.current?.focus();
    },
    [sending],
  );

  const handleOpen = useCallback(() => {
    onOpen?.();
    setReason('');
    setSendState('idle');
    setSendError('');
    setOpen(true);
  }, [onOpen]);

  const handleSend = useCallback(async () => {
    if (sending) return;
    const trimmed = reason.trim();
    if (codePointCount(trimmed) > REPORT_REASON_MAX_CODE_POINTS) {
      setSendState('overlong');
      setSendError(REPORT_OVERLONG_COPY);
      return;
    }

    setSendState('sending');
    setSendError('');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);
    try {
      const response = await fetch(`/api/moments/${encodeURIComponent(momentId)}/report`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(trimmed ? { reason: trimmed } : {}),
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => null)) as ReportResponse | null;

      if (response.status === 429) {
        setSendState('rate');
        setSendError(REPORT_RATE_COPY);
        return;
      }
      if (!response.ok || !payload || payload.reported !== true) {
        setSendState('failed');
        setSendError(REPORT_FAILED_COPY);
        return;
      }

      setSendState('idle');
      setOpen(false);
      if (payload.hidden) {
        setOutcome('hidden');
        setAnnouncement(REPORT_SENT_COPY);
        onHidden?.();
        return;
      }
      if (payload.already_reported) {
        setOutcome('reported');
        setAnnouncement(REPORT_DUPLICATE_COPY);
        return;
      }
      setOutcome('reported');
      setAnnouncement(REPORT_SENT_COPY);
    } catch {
      // AbortError (no answer within 10 s) lands here too: the dialog stays, dismissal returns.
      setSendState('failed');
      setSendError(REPORT_FAILED_COPY);
    } finally {
      window.clearTimeout(timeout);
    }
  }, [momentId, onHidden, reason, sending]);

  const reported = outcome !== 'none';

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="text-button report-trigger"
        aria-label={reported ? `${outcome === 'hidden' ? 'Hidden after review' : 'Reported'}: ${stamp}` : `Report ${stamp}`}
        aria-disabled={reported ? true : undefined}
        data-report-trigger="1"
        data-report-outcome={outcome}
        onClick={() => {
          if (reported) return;
          handleOpen();
        }}
      >
        {outcome === 'hidden' ? 'Hidden after review' : outcome === 'reported' ? 'Reported' : 'Report'}
      </button>

      <dialog
        ref={dialogRef}
        className="report-dialog"
        aria-labelledby="report-title"
        onCancel={(event) => {
          event.preventDefault();
          closeDialog();
        }}
      >
        <h2 className="report-title" id="report-title">
          Report this moment
        </h2>
        <p className="report-text">Tell us what’s wrong with this post.</p>

        <label className="field-label" htmlFor={`report-reason-${momentId}`}>
          Reason <span className="report-optional">(optional)</span>
        </label>
        <textarea
          id={`report-reason-${momentId}`}
          className="message-input report-reason"
          rows={3}
          value={reason}
          readOnly={sending}
          aria-invalid={sendState === 'overlong' ? true : undefined}
          aria-describedby={sendError ? `report-error-${momentId}` : undefined}
          onChange={(event) => {
            setReason(event.target.value);
            if (sendState === 'overlong') {
              setSendState('idle');
              setSendError('');
            }
          }}
        />

        {sendError ? (
          <p className="report-error" id={`report-error-${momentId}`} role="alert">
            {sendError}
          </p>
        ) : null}

        <div className="report-actions">
          <button type="button" className="quiet-secondary" ref={cancelRef} onClick={() => closeDialog()} disabled={sending}>
            Cancel
          </button>
          <button type="button" className="cta" aria-busy={sending ? true : undefined} onClick={handleSend} aria-disabled={sending ? true : undefined}>
            {sending ? 'Sending…' : 'Send report'}
          </button>
        </div>
      </dialog>

      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}

export default ReportButton;
