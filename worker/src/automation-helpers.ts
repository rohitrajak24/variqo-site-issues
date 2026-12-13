// Attachment loading, email bundle building, leadership contact resolution, and WA media fan-out.
import { hasAllSiteReadScope, type KeyFetcher, type WorkerEnv } from "./auth";
import type { BriefAttachmentRef } from "./brief-formatter";
import type { EmailAttachment } from "./email-dispatch";
import { createSignedPhotoUrl, readAttachmentBytes } from "./media";
import type { MemberRow } from "./members";
import type { SiteIssueRow } from "./site-issues";
import { deliverWhatsappDirect, normalizeTransport, sanitizeParam } from "./whatsapp-dispatch";

const MAX_EMAIL_ATTACHMENTS_BYTES = 10 * 1024 * 1024;
const MAX_WA_ATTACHMENTS_PER_SCOPE = 5;

export interface LoadedAttachment {
  readonly row: SiteIssueRow;
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
}

export interface DispatchOutcomeLike {
  readonly status: string;
  readonly transport: string;
  readonly providerMsgId: string;
  readonly errorDetail: string;
}

export interface PendingDispatchRecord {
  readonly dispatch_id: string;
  readonly scope_key: string;
  readonly scope_label: string;
  readonly recipient_name: string;
  readonly channel: "whatsapp" | "email";
  readonly target: string;
  readonly pdf_r2_key: string;
  readonly issue_count: number;
  readonly high_count: number;
  readonly delivery_status: string;
  readonly transport: string;
  readonly provider_msg_id: string;
  readonly error_detail: string;
}

export function newAutoId(prefix: string, now: Date): string {
  const stamp = now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "");
  return `${prefix}${stamp}${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
}

export function buildDispatchRecord(
  dispatchId: string,
  meta: {
    readonly scopeKey: string;
    readonly scopeLabel: string;
    readonly recipientName: string;
    readonly channel: "whatsapp" | "email";
    readonly target: string;
    readonly r2Key: string;
    readonly issueCount: number;
    readonly highCount: number;
  },
  outcome: DispatchOutcomeLike,
): PendingDispatchRecord {
  return {
    dispatch_id: dispatchId,
    scope_key: meta.scopeKey,
    scope_label: meta.scopeLabel,
    recipient_name: meta.recipientName,
    channel: meta.channel,
    target: meta.target,
    pdf_r2_key: meta.r2Key,
    issue_count: meta.issueCount,
    high_count: meta.highCount,
    delivery_status: outcome.status,
    transport: outcome.transport,
    provider_msg_id: outcome.providerMsgId,
    error_detail: outcome.errorDetail,
  };
}

export function resolveLeadershipContacts(
  env: WorkerEnv,
  members: readonly MemberRow[],
): { readonly emails: string[]; readonly waTargets: Array<{ name: string; target: string }> } {
  const emailSet = new Set<string>();
  const waMap = new Map<string, string>();
  for (const raw of (env.LEADERSHIP_EMAILS ?? "").split(",")) {
    const clean = raw.trim().toLowerCase();
    if (clean.includes("@")) emailSet.add(clean);
  }
  for (const m of members) {
    if (!hasAllSiteReadScope(m.role)) continue;
    emailSet.add(m.email.toLowerCase());
    if (m.whatsapp_phone !== "") waMap.set(m.whatsapp_phone, m.name);
  }
  for (const raw of (env.LEADERSHIP_WHATSAPP_TARGETS ?? "").split(",")) {
    const clean = raw.trim();
    if (clean === "") continue;
    const colon = clean.lastIndexOf(":");
    const name = colon > 0 ? clean.slice(0, colon).trim() : "Variqo Leadership";
    const target = colon > 0 ? clean.slice(colon + 1).trim() : clean;
    if (/^\+[1-9]\d{7,14}$/.test(target) && !waMap.has(target)) {
      waMap.set(target, name || "Variqo Leadership");
    }
  }
  return {
    emails: [...emailSet],
    waTargets: [...waMap.entries()].map(([target, name]) => ({ name, target })),
  };
}

export async function loadSignedAttachmentMap(env: WorkerEnv, rows: readonly SiteIssueRow[], now: Date): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const keys = [...new Set(rows.map((r) => r.photo_key).filter((k) => k !== ""))];
  for (const key of keys) {
    map.set(key, await createSignedPhotoUrl(env, key, now));
  }
  return map;
}

export async function loadScopeAttachments(
  env: WorkerEnv,
  rows: readonly SiteIssueRow[],
  signedUrls: ReadonlyMap<string, string>,
): Promise<{ readonly refs: BriefAttachmentRef[]; readonly loaded: LoadedAttachment[] }> {
  const refs: BriefAttachmentRef[] = [];
  const loaded: LoadedAttachment[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (r.photo_key === "" || seen.has(r.photo_key)) continue;
    seen.add(r.photo_key);
    const signedUrl = signedUrls.get(r.photo_key) ?? "";
    const stored = await readAttachmentBytes(env, r.photo_key);
    if (stored !== null) {
      refs.push({ photoKey: r.photo_key, filename: stored.filename, siteName: r.site_name, signedUrl });
      loaded.push({ row: r, bytes: stored.bytes, filename: stored.filename, mimeType: stored.contentType });
    } else {
      refs.push({ photoKey: r.photo_key, filename: r.attachment_name || r.photo_key, siteName: r.site_name, signedUrl });
    }
  }
  return { refs, loaded };
}

export function buildEmailAttachmentList(
  pdfFilename: string,
  pdfBytes: Uint8Array,
  loaded: readonly LoadedAttachment[],
): EmailAttachment[] {
  const out: EmailAttachment[] = [{ filename: pdfFilename, bytes: pdfBytes, contentType: "application/pdf" }];
  let total = pdfBytes.byteLength;
  for (const item of loaded) {
    if (total + item.bytes.byteLength > MAX_EMAIL_ATTACHMENTS_BYTES) continue;
    out.push({ filename: item.filename, bytes: item.bytes, contentType: item.mimeType });
    total += item.bytes.byteLength;
  }
  return out;
}

export async function sendSiteAttachmentsOnWhatsapp(
  env: WorkerEnv,
  opts: {
    readonly scopeKey: string;
    readonly scopeLabel: string;
    readonly recipientName: string;
    readonly recipientRole: "ceo" | "cc";
    readonly target: string;
    readonly otherCeoSites: readonly string[];
    readonly loaded: readonly LoadedAttachment[];
    readonly r2Key: string;
  },
  fetcher: KeyFetcher,
  now: Date,
): Promise<PendingDispatchRecord[]> {
  if (opts.target.trim() === "" || normalizeTransport(env.WHATSAPP_TRANSPORT) !== "meta") {
    return [];
  }
  const records: PendingDispatchRecord[] = [];
  for (const item of opts.loaded.slice(0, MAX_WA_ATTACHMENTS_PER_SCOPE)) {
    const kind = "document" as const;
    const tpl = (env.META_WHATSAPP_ATTACHMENT_TEMPLATE_NAME ?? "variqo_site_attachment_v1").trim() || "variqo_site_attachment_v1";
    const attId = newAutoId("BA", now);
    const res = await deliverWhatsappDirect(
      env,
      {
        refId: attId,
        siteName: item.row.site_name,
        channelKey: opts.scopeKey,
        recipientName: opts.recipientName,
        recipientRole: opts.recipientRole,
        target: opts.target,
        messageText: `Please find the attached file for ${item.row.site_name}: ${item.filename} (${item.row.issue}).`,
        templateParams: [sanitizeParam(`${item.row.site_name} — Supporting Attachment`, 80), sanitizeParam(`Attached file: ${item.filename} (${item.row.issue})`, 200)],
        templateName: tpl,
        mediaAttachment: { bytes: item.bytes, mimeType: item.mimeType, filename: item.filename, kind },
        otherCeoSites: opts.otherCeoSites,
      },
      fetcher,
      now,
    );
    records.push(
      buildDispatchRecord(
        attId,
        { scopeKey: `${opts.scopeKey}_att`, scopeLabel: `[Site: ${item.row.site_name}] ${opts.scopeLabel} [File: ${item.filename}]`, recipientName: opts.recipientName, channel: "whatsapp", target: opts.target, r2Key: opts.r2Key, issueCount: 1, highCount: item.row.criticality === "High" ? 1 : 0 },
        res,
      ),
    );
  }
  return records;
}
