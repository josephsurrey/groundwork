/**
 * F-077 email sender seam (§7.10(c) lines 166–170, §8 lines 230–231): the
 * injectable transport behind the daily-digest function. The deployed Deno
 * wrapper (supabase/functions/daily-digest/index.ts) selects the
 * Resend-compatible HTTP sender ONLY when the API-key env is present — the
 * key lives in the function's env config, never in source or the app bundle
 * (secret-scan enforces). Dev/E2E injects the RECORDING double: no real
 * email ever leaves the stub (spec deliverable 2), while every send stays
 * assertable as text. Like the push seam (F-076), failures are outcomes,
 * never throws — the digest is best-effort (§3 line 82).
 */

/** One email the digest sends: plain text only (spec out-of-scope note). */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

/** One send's outcome (the double records; HTTP maps the status). */
export interface EmailSendOutcome {
  ok: boolean;
  /** The provider's HTTP status on failure, when one exists. */
  statusCode?: number;
  message?: string;
}

/**
 * The injectable sender at the stub/edge-function boundary (deliverable 2):
 * the edge function wires the Resend-compatible HTTP implementation when the
 * API-key env is present; dev/E2E injects the recording double.
 */
export interface EmailSender {
  send(message: EmailMessage): Promise<EmailSendOutcome>;
}

export interface RecordedEmailSend {
  at: string;
  message: EmailMessage;
}

export interface RecordingEmailSender extends EmailSender {
  /** Copies of every recorded send, in order (callers never hold the list). */
  sends(): RecordedEmailSend[];
  reset(): void;
}

/** The dev/E2E double: records sends, always succeeds, never emails. */
export function createRecordingEmailSender(
  now: () => string = () => new Date().toISOString(),
): RecordingEmailSender {
  const recorded: RecordedEmailSend[] = [];
  return {
    async send(message: EmailMessage): Promise<EmailSendOutcome> {
      recorded.push({
        at: now(),
        message: { ...message },
      });
      return { ok: true };
    },
    sends(): RecordedEmailSend[] {
      return recorded.map((send) => ({ at: send.at, message: { ...send.message } }));
    },
    reset(): void {
      recorded.length = 0;
    },
  };
}

export interface ResendEmailSenderOptions {
  /** The provider API key (function env config — never committed). */
  apiKey: string;
  /** The verified-domain sender address (§8: the human setup step). */
  from: string;
  /** Injectable for tests; the wrapper passes the runtime fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * The Resend-compatible HTTP implementation (spec deliverable 2): a plain
 * POST to the provider's send endpoint with the key in the Authorization
 * header. Every failure maps to an outcome — a network error or non-2xx
 * never throws into the digest loop (deliverable 4's best-effort invariant).
 */
export function createResendEmailSender(
  options: ResendEmailSenderOptions,
): EmailSender {
  const { apiKey, from } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    async send(message: EmailMessage): Promise<EmailSendOutcome> {
      try {
        const response = await fetchImpl("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            from,
            to: message.to,
            subject: message.subject,
            text: message.text,
          }),
        });
        if (response.ok) return { ok: true };
        return {
          ok: false,
          statusCode: response.status,
          message: `Email provider returned HTTP ${response.status}`,
        };
      } catch (error) {
        return {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}
