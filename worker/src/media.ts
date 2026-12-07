// Cloudflare R2 storage & HMAC-signed access for site issue attachments (photos, PDFs, Office files) & 11:11 AM PDFs.
import { encodeBase64Url, type TeamMember, type WorkerEnv } from "./auth";
import { istToday } from "./dates";
import { HttpError } from "./http";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import photoByKeySql from "./sql/photo_by_key.sql";
import photoInsertSql from "./sql/photo_insert.sql";

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const PHOTO_KEY_RE = /^[A-Za-z0-9_-]{4,64}$/;
const BRIEF_KEY_RE = /^briefs\/\d{4}-\d{2}-\d{2}\/[a-z0-9_-]{2,48}\.pdf$/;
const HMAC_ALG = { name: "HMAC", hash: "SHA-256" } as const;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
  "text/csv": "csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "text/plain": "txt",
};

const EXT_TO_MIME: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  doc: "application/msword",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
};

export interface PhotoRow {
  readonly photo_key: string;
  readonly site_name: string;
  readonly content_type: string;
  readonly byte_size: number;
  readonly uploaded_by: string;
  readonly uploaded_at: string;
  readonly original_name: string;
}

export interface StoredAttachmentBytes {
  readonly photoKey: string;
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

function signingSecret(env: WorkerEnv): string {
  return (env.SESSION_SECRET ?? env.RUNNER_TOKEN ?? "variqo-media-signing-key").trim();
}

async function hmacSignature(env: WorkerEnv, payload: string): Promise<string> {
  const raw = new TextEncoder().encode(signingSecret(env));
  const key = await crypto.subtle.importKey("raw", raw, HMAC_ALG, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return encodeBase64Url(new Uint8Array(sig));
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function publicApiBase(env: WorkerEnv): string {
  const fallbackOrigin = (env.PUBLIC_BASE_URL ?? "https://tools.variqo.in/issues").replace(/\/issues\/?$/, "").replace(/\/+$/, "");
  return (env.PUBLIC_API_BASE_URL ?? `${fallbackOrigin}/api/v2`).replace(/\/+$/, "");
}

export function sanitizeFilename(raw: string, fallbackExt: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  const clean = base.replaceAll(/[^\w.\-() ]+/g, "_").trim().slice(0, 100);
  if (clean === "" || clean === "." || clean === "..") {
    return `attachment.${fallbackExt}`;
  }
  return clean;
}

function normalizeMime(rawMime: string, filename: string): string {
  const clean = rawMime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (clean === "image/jpg") return "image/jpeg";
  if (MIME_TO_EXT[clean] !== undefined) return clean;
  const ext = filename.split(".").pop()?.trim().toLowerCase() ?? "";
  if (EXT_TO_MIME[ext] !== undefined) return EXT_TO_MIME[ext];
  return "";
}

export async function createSignedBriefUrl(env: WorkerEnv, r2Key: string, now: Date, ttlDays = 7): Promise<string> {
  const apiBase = publicApiBase(env);
  const exp = Math.floor(now.getTime() / 1000) + ttlDays * 86_400;
  const sig = await hmacSignature(env, `/api/v2/briefs/archive|${r2Key}|${exp}`);
  return `${apiBase}/briefs/archive?key=${encodeURIComponent(r2Key)}&exp=${exp}&sig=${sig}`;
}

export async function createSignedPhotoUrl(env: WorkerEnv, photoKey: string, now: Date, ttlDays = 14): Promise<string> {
  const apiBase = publicApiBase(env);
  const exp = Math.floor(now.getTime() / 1000) + ttlDays * 86_400;
  const sig = await hmacSignature(env, `/api/v2/photos/${photoKey}|${exp}`);
  return `${apiBase}/attachments/${photoKey}?exp=${exp}&sig=${sig}`;
}

export async function createSignedCeoBoardUrl(env: WorkerEnv, scopeKey: string, now: Date, ttlDays = 7): Promise<string> {
  const apiBase = publicApiBase(env);
  const exp = Math.floor(now.getTime() / 1000) + ttlDays * 86_400;
  const sig = await hmacSignature(env, `/api/v2/ceo/brief|${scopeKey}|${exp}`);
  return `${apiBase}/ceo/brief?scope=${encodeURIComponent(scopeKey)}&exp=${exp}&sig=${sig}`;
}

export async function verifyCeoBoardToken(
  env: WorkerEnv,
  scopeKey: string,
  expParam: string | null,
  sigParam: string | null,
  now: Date,
): Promise<boolean> {
  if (scopeKey.trim() === "") return false;
  return verifySignedQuery(env, `/api/v2/ceo/brief|${scopeKey}`, expParam, sigParam, now);
}

export async function verifySignedQuery(env: WorkerEnv, payload: string, expParam: string | null, sigParam: string | null, now: Date): Promise<boolean> {
  if (expParam === null || sigParam === null || !/^\d{9,12}$/.test(expParam)) {
    return false;
  }
  const exp = Number(expParam);
  if (exp < Math.floor(now.getTime() / 1000)) {
    return false;
  }
  const expected = await hmacSignature(env, `${payload}|${exp}`);
  return constantTimeEq(expected, sigParam);
}

async function readUploadPayload(request: Request, url: URL): Promise<{
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly siteName: string;
  readonly originalName: string;
}> {
  const ctHeader = (request.headers.get("content-type") ?? "").toLowerCase();
  const siteHint = (url.searchParams.get("site") ?? request.headers.get("x-variqo-site") ?? "").trim().slice(0, 120);
  const rawNameHeader = request.headers.get("x-variqo-filename") ?? "";
  if (ctHeader.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const entry = form.get("file");
    if (!(entry instanceof File)) {
      throw new HttpError(400, "bad_entry", "Multipart form requires a 'file' attachment");
    }
    const mime = normalizeMime(entry.type, entry.name);
    if (mime === "") {
      throw new HttpError(400, "bad_entry", "Supported files: JPEG, PNG, WebP, GIF, HEIC, PDF, Excel, Word, PowerPoint, CSV, TXT");
    }
    const bytes = new Uint8Array(await entry.arrayBuffer());
    const formSite = typeof form.get("site_name") === "string" ? String(form.get("site_name")).trim().slice(0, 120) : siteHint;
    return {
      contentType: mime,
      bytes,
      siteName: formSite,
      originalName: sanitizeFilename(entry.name || rawNameHeader, MIME_TO_EXT[mime] ?? "bin"),
    };
  }
  const rawName = decodeHeaderFilename(rawNameHeader);
  const mime = normalizeMime(ctHeader, rawName);
  if (mime === "") {
    throw new HttpError(400, "bad_entry", "Unsupported attachment Content-Type (use Image, PDF, Excel, Word, CSV, or TXT)");
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  return {
    contentType: mime,
    bytes,
    siteName: siteHint,
    originalName: sanitizeFilename(rawName, MIME_TO_EXT[mime] ?? "bin"),
  };
}

function decodeHeaderFilename(raw: string): string {
  if (raw === "") return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function saveAttachmentToR2AndDb(
  env: WorkerEnv,
  opts: {
    readonly keyPrefix: "PH" | "CM";
    readonly r2Folder: "attachments" | "inbound";
    readonly siteName: string;
    readonly contentType: string;
    readonly originalName: string;
    readonly bytes: Uint8Array;
    readonly uploadedBy: string;
    readonly auditAction: string;
    readonly now: Date;
  },
): Promise<{ readonly photoKey: string; readonly r2Key: string }> {
  if (env.MEDIA_BUCKET === undefined) {
    throw new HttpError(503, "media_unavailable", "R2 MEDIA_BUCKET binding is not configured");
  }
  const asOn = istToday(opts.now);
  const stamp = opts.now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "");
  const rand = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const photoKey = `${opts.keyPrefix}_${stamp}_${rand}`;
  const ext = MIME_TO_EXT[opts.contentType] ?? "bin";
  const r2Key = `${opts.r2Folder}/${asOn}/${photoKey}.${ext}`;
  const nowUtc = opts.now.toISOString();

  await env.MEDIA_BUCKET.put(r2Key, opts.bytes, {
    httpMetadata: { contentType: opts.contentType },
    customMetadata: { photo_key: photoKey, site_name: opts.siteName, uploaded_by: opts.uploadedBy, original_name: opts.originalName },
  });
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(photoInsertSql).bind(
      photoKey,
      opts.siteName,
      opts.contentType,
      opts.bytes.byteLength,
      opts.uploadedBy,
      nowUtc,
      opts.originalName,
    ),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(
      nowUtc,
      opts.uploadedBy,
      opts.auditAction,
      photoKey,
      JSON.stringify({ site_name: opts.siteName, r2_key: r2Key, original_name: opts.originalName, bytes: opts.bytes.byteLength }),
    ),
  ]);
  return { photoKey, r2Key };
}

export async function uploadSitePhoto(
  request: Request,
  env: WorkerEnv,
  member: TeamMember,
  now: Date,
): Promise<{
  readonly photo_key: string;
  readonly photo_url: string;
  readonly attachment_name: string;
  readonly content_type: string;
  readonly byte_size: number;
}> {
  if (member.role !== "admin" && member.role !== "editor") {
    throw new HttpError(403, "forbidden", "editor or admin role required to upload attachments");
  }
  const url = new URL(request.url);
  const payload = await readUploadPayload(request, url);
  if (payload.bytes.byteLength === 0 || payload.bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    throw new HttpError(400, "bad_entry", "Attachment size must be between 1 byte and 15 MB");
  }
  const saved = await saveAttachmentToR2AndDb(env, {
    keyPrefix: "PH",
    r2Folder: "attachments",
    siteName: payload.siteName,
    contentType: payload.contentType,
    originalName: payload.originalName,
    bytes: payload.bytes,
    uploadedBy: member.email,
    auditAction: "attachment_uploaded",
    now,
  });
  return {
    photo_key: saved.photoKey,
    photo_url: `/api/v2/attachments/${saved.photoKey}`,
    attachment_name: payload.originalName,
    content_type: payload.contentType,
    byte_size: payload.bytes.byteLength,
  };
}

export async function storeInboundClientMedia(
  env: WorkerEnv,
  bytes: Uint8Array,
  contentType: string,
  originalName: string,
  senderLabel: string,
  now: Date,
): Promise<{ readonly photoKey: string; readonly cleanName: string; readonly mime: string }> {
  const mime = normalizeMime(contentType, originalName) || "application/octet-stream";
  const ext = MIME_TO_EXT[mime] ?? "bin";
  const cleanName = sanitizeFilename(originalName, ext);
  const saved = await saveAttachmentToR2AndDb(env, {
    keyPrefix: "CM",
    r2Folder: "inbound",
    siteName: "CLIENT-REPLY",
    contentType: mime,
    originalName: cleanName,
    bytes,
    uploadedBy: senderLabel,
    auditAction: "client_media_saved",
    now,
  });
  return { photoKey: saved.photoKey, cleanName, mime };
}

async function fetchR2ObjectForMeta(env: WorkerEnv, meta: PhotoRow): Promise<R2ObjectBody | null> {
  if (env.MEDIA_BUCKET === undefined) {
    return null;
  }
  const ext = MIME_TO_EXT[meta.content_type] ?? "bin";
  const datePart = `${meta.uploaded_at.slice(0, 10)}`;
  const asOnIst = istToday(new Date(meta.uploaded_at));
  const candidates = [
    `attachments/${asOnIst}/${meta.photo_key}.${ext}`,
    `attachments/${datePart}/${meta.photo_key}.${ext}`,
    `inbound/${asOnIst}/${meta.photo_key}.${ext}`,
    `inbound/${datePart}/${meta.photo_key}.${ext}`,
    `photos/${asOnIst}/${meta.photo_key}.${ext}`,
    `photos/${datePart}/${meta.photo_key}.${ext}`,
  ];
  for (const key of candidates) {
    const obj = await env.MEDIA_BUCKET.get(key);
    if (obj !== null) return obj;
  }
  return null;
}

export async function readAttachmentBytes(env: WorkerEnv, photoKey: string): Promise<StoredAttachmentBytes | null> {
  if (!PHOTO_KEY_RE.test(photoKey) || env.MEDIA_BUCKET === undefined) {
    return null;
  }
  const meta = await env.DB_ISSUES.prepare(photoByKeySql).bind(photoKey).first<PhotoRow>();
  if (meta === null) {
    return null;
  }
  const obj = await fetchR2ObjectForMeta(env, meta);
  if (obj === null) {
    return null;
  }
  const bytes = new Uint8Array(await obj.arrayBuffer());
  const ext = MIME_TO_EXT[meta.content_type] ?? "bin";
  return {
    photoKey,
    filename: sanitizeFilename(meta.original_name || `${photoKey}.${ext}`, ext),
    contentType: meta.content_type,
    bytes,
  };
}

export async function serveSitePhoto(
  photoKey: string,
  env: WorkerEnv,
  url: URL,
  now: Date,
  authedMember: TeamMember | null,
): Promise<Response> {
  if (!PHOTO_KEY_RE.test(photoKey)) {
    throw new HttpError(400, "bad_entry", "Invalid attachment key");
  }
  const sigOk = await verifySignedQuery(env, `/api/v2/photos/${photoKey}`, url.searchParams.get("exp"), url.searchParams.get("sig"), now);
  if (!sigOk && authedMember === null) {
    throw new HttpError(401, "unauthorized");
  }
  if (env.MEDIA_BUCKET === undefined) {
    throw new HttpError(503, "media_unavailable", "R2 MEDIA_BUCKET binding is not configured");
  }
  const meta = await env.DB_ISSUES.prepare(photoByKeySql).bind(photoKey).first<PhotoRow>();
  if (meta === null) {
    throw new HttpError(404, "not_found");
  }
  const obj = await fetchR2ObjectForMeta(env, meta);
  if (obj === null) {
    throw new HttpError(404, "not_found");
  }
  const ext = MIME_TO_EXT[meta.content_type] ?? "bin";
  const safeName = sanitizeFilename(meta.original_name || `${photoKey}.${ext}`, ext);
  return new Response(obj.body, {
    status: 200,
    headers: {
      "content-type": meta.content_type,
      "content-disposition": `inline; filename="${safeName}"`,
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}

export const serveSiteAttachment = serveSitePhoto;

export async function serveArchivedBriefPdf(
  r2Key: string,
  env: WorkerEnv,
  url: URL,
  now: Date,
  authedMember: TeamMember | null,
): Promise<Response> {
  if (!BRIEF_KEY_RE.test(r2Key)) {
    throw new HttpError(400, "bad_entry", "Invalid brief PDF key");
  }
  const sigOk = await verifySignedQuery(
    env,
    `/api/v2/briefs/archive|${r2Key}`,
    url.searchParams.get("exp"),
    url.searchParams.get("sig"),
    now,
  );
  if (!sigOk && authedMember?.role !== "admin") {
    throw new HttpError(authedMember === null ? 401 : 403, authedMember === null ? "unauthorized" : "forbidden");
  }
  if (env.MEDIA_BUCKET === undefined) {
    throw new HttpError(503, "media_unavailable", "R2 MEDIA_BUCKET binding is not configured");
  }
  const obj = await env.MEDIA_BUCKET.get(r2Key);
  if (obj === null) {
    throw new HttpError(404, "not_found");
  }
  const filename = r2Key.split("/").pop() ?? "variqo-brief.pdf";
  return new Response(obj.body, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${filename}"`,
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    },
  });
}
