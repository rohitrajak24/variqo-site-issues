// Pluggable Email dispatcher (`off` | `queue` | `resend` | `webhook`) with multi-attachment & urgent priority support.
import type { KeyFetcher, WorkerEnv } from "./auth";

export type EmailTransport = "off" | "queue" | "resend" | "webhook";

export interface EmailAttachment {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly contentType?: string;
}

export interface EmailSendRequest {
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
  readonly attachment?: EmailAttachment;
  readonly attachments?: readonly EmailAttachment[];
  readonly highPriority?: boolean;
}

export interface EmailSendOutcome {
  readonly status: "queued" | "sent" | "failed" | "skipped_unconfigured";
  readonly transport: EmailTransport;
  readonly providerMsgId: string;
  readonly errorDetail: string;
}

export function normalizeEmailTransport(raw?: string): EmailTransport {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "queue" || clean === "resend" || clean === "webhook" || clean === "off") {
    return clean;
  }
  return "off";
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

function collectAttachments(req: EmailSendRequest): readonly EmailAttachment[] {
  if (req.attachments !== undefined && req.attachments.length > 0) {
    return req.attachments;
  }
  return req.attachment !== undefined ? [req.attachment] : [];
}

async function sendViaResend(env: WorkerEnv, req: EmailSendRequest, fetcher: KeyFetcher): Promise<EmailSendOutcome> {
  const apiKey = (env.RESEND_API_KEY ?? "").trim();
  const from = (env.EMAIL_FROM ?? "Variqo Site Briefs <briefs@variqo.in>").trim();
  if (apiKey === "") {
    return { status: "failed", transport: "resend", providerMsgId: "", errorDetail: "RESEND_API_KEY is missing" };
  }
  const files = collectAttachments(req);
  const attachments =
    files.length === 0
      ? undefined
      : files.map((f) => ({ filename: f.filename, content: bytesToBase64(f.bytes) }));
  const headers = req.highPriority === true ? { "X-Priority": "1", Importance: "High" } : undefined;
  const res = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      from,
      to: req.to,
      subject: req.subject,
      text: req.text,
      ...(req.html === undefined ? {} : { html: req.html }),
      ...(headers === undefined ? {} : { headers }),
      ...(attachments === undefined ? {} : { attachments }),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) {
    return { status: "sent", transport: "resend", providerMsgId: typeof body["id"] === "string" ? body["id"] : "", errorDetail: "" };
  }
  const msg = typeof body["message"] === "string" ? body["message"] : `resend_http_${res.status}`;
  return { status: "failed", transport: "resend", providerMsgId: "", errorDetail: msg };
}

async function sendViaWebhook(env: WorkerEnv, req: EmailSendRequest, fetcher: KeyFetcher): Promise<EmailSendOutcome> {
  const url = (env.EMAIL_WEBHOOK_URL ?? "").trim();
  if (url === "") {
    return { status: "failed", transport: "webhook", providerMsgId: "", errorDetail: "EMAIL_WEBHOOK_URL is missing" };
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  const token = (env.EMAIL_WEBHOOK_TOKEN ?? "").trim();
  if (token !== "") {
    headers["authorization"] = `Bearer ${token}`;
  }
  const files = collectAttachments(req);
  const primary = files[0];
  const encodedFiles = files.map((f) => ({ filename: f.filename, content_type: f.contentType ?? "application/octet-stream", base64: bytesToBase64(f.bytes) }));
  const res = await fetcher(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      from: (env.EMAIL_FROM ?? "Variqo Site Briefs <briefs@variqo.in>").trim(),
      to: req.to,
      subject: req.subject,
      text: req.text,
      html: req.html ?? "",
      priority: req.highPriority === true ? "high" : "normal",
      ...(primary === undefined ? {} : { pdf_filename: primary.filename, pdf_base64: bytesToBase64(primary.bytes) }),
      ...(encodedFiles.length === 0 ? {} : { attachments: encodedFiles }),
    }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok) {
    return { status: "sent", transport: "webhook", providerMsgId: typeof body["id"] === "string" ? body["id"] : "", errorDetail: "" };
  }
  const msg = typeof body["error"] === "string" ? body["error"] : `webhook_http_${res.status}`;
  return { status: "failed", transport: "webhook", providerMsgId: "", errorDetail: msg };
}

export async function dispatchEmailMessage(env: WorkerEnv, req: EmailSendRequest, fetcher: KeyFetcher): Promise<EmailSendOutcome> {
  const transport = normalizeEmailTransport(env.EMAIL_TRANSPORT);
  if (req.to.length === 0) {
    return { status: "skipped_unconfigured", transport, providerMsgId: "", errorDetail: "No recipient email configured" };
  }
  if (transport === "off") {
    return { status: "skipped_unconfigured", transport, providerMsgId: "", errorDetail: "EMAIL_TRANSPORT=off" };
  }
  if (transport === "queue") {
    return { status: "queued", transport, providerMsgId: "", errorDetail: "Queued in dry-run mode (EMAIL_TRANSPORT=queue)" };
  }
  try {
    return transport === "resend" ? await sendViaResend(env, req, fetcher) : await sendViaWebhook(env, req, fetcher);
  } catch (err) {
    return {
      status: "failed",
      transport,
      providerMsgId: "",
      errorDetail: err instanceof Error ? err.message : String(err),
    };
  }
}
