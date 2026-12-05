// Cloudflare R2 storage & HMAC-signed access for site issue photos and 10:30 AM archived Variqo PDFs.
import { encodeBase64Url, type TeamMember, type WorkerEnv } from "./auth";
import { istToday } from "./dates";
import { HttpError } from "./http";
import auditLogInsertSql from "./sql/audit_log_insert.sql";
import photoByKeySql from "./sql/photo_by_key.sql";
import photoInsertSql from "./sql/photo_insert.sql";

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const PHOTO_KEY_RE = /^[A-Za-z0-9_-]{4,64}$/;
const BRIEF_KEY_RE = /^briefs\/\d{4}-\d{2}-\d{2}\/[a-z0-9_-]{2,48}\.pdf$/;
const HMAC_ALG = { name: "HMAC", hash: "SHA-256" } as const;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

interface PhotoRow {
  readonly photo_key: string;
  readonly site_name: string;
  readonly content_type: string;
  readonly byte_size: number;
  readonly uploaded_by: string;
  readonly uploaded_at: string;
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
  return `${apiBase}/photos/${photoKey}?exp=${exp}&sig=${sig}`;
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
}> {
  const ctHeader = (request.headers.get("content-type") ?? "").toLowerCase();
  const siteHint = (url.searchParams.get("site") ?? request.headers.get("x-variqo-site") ?? "").trim().slice(0, 120);
  if (ctHeader.startsWith("multipart/form-data")) {
    const form = await request.formData();
    const entry = form.get("file");
    if (!(entry instanceof File)) {
      throw new HttpError(400, "bad_entry", "Multipart form requires a 'file' image");
    }
    const mime = entry.type.toLowerCase();
    if (MIME_TO_EXT[mime] === undefined) {
      throw new HttpError(400, "bad_entry", "Photo must be JPEG, PNG, or WebP");
    }
    const bytes = new Uint8Array(await entry.arrayBuffer());
    const formSite = typeof form.get("site_name") === "string" ? String(form.get("site_name")).trim().slice(0, 120) : siteHint;
    return { contentType: mime === "image/jpg" ? "image/jpeg" : mime, bytes, siteName: formSite };
  }
  const mime = ctHeader.split(";")[0]?.trim() ?? "";
  if (MIME_TO_EXT[mime] === undefined) {
    throw new HttpError(400, "bad_entry", "Photo Content-Type must be image/jpeg, image/png, or image/webp");
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  return { contentType: mime === "image/jpg" ? "image/jpeg" : mime, bytes, siteName: siteHint };
}

export async function uploadSitePhoto(
  request: Request,
  env: WorkerEnv,
  member: TeamMember,
  now: Date,
): Promise<{ readonly photo_key: string; readonly photo_url: string; readonly content_type: string; readonly byte_size: number }> {
  if (member.role !== "admin" && member.role !== "editor") {
    throw new HttpError(403, "forbidden", "editor or admin role required to upload photos");
  }
  if (env.MEDIA_BUCKET === undefined) {
    throw new HttpError(503, "media_unavailable", "R2 MEDIA_BUCKET binding is not configured");
  }
  const url = new URL(request.url);
  const payload = await readUploadPayload(request, url);
  if (payload.bytes.byteLength === 0 || payload.bytes.byteLength > MAX_PHOTO_BYTES) {
    throw new HttpError(400, "bad_entry", "Photo size must be between 1 byte and 5 MB");
  }
  const asOn = istToday(now);
  const stamp = now.toISOString().replaceAll(/[-:]/g, "").slice(0, 15).replace("T", "");
  const rand = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const photoKey = `PH_${stamp}_${rand}`;
  const ext = MIME_TO_EXT[payload.contentType] ?? "jpg";
  const r2Key = `photos/${asOn}/${photoKey}.${ext}`;
  const nowUtc = now.toISOString();

  await env.MEDIA_BUCKET.put(r2Key, payload.bytes, {
    httpMetadata: { contentType: payload.contentType },
    customMetadata: { photo_key: photoKey, site_name: payload.siteName, uploaded_by: member.email },
  });
  await env.DB_ISSUES.batch([
    env.DB_ISSUES.prepare(photoInsertSql).bind(
      photoKey,
      payload.siteName,
      payload.contentType,
      payload.bytes.byteLength,
      member.email,
      nowUtc,
    ),
    env.DB_ISSUES.prepare(auditLogInsertSql).bind(
      nowUtc,
      member.email,
      "photo_uploaded",
      photoKey,
      JSON.stringify({ site_name: payload.siteName, r2_key: r2Key, bytes: payload.bytes.byteLength }),
    ),
  ]);
  return {
    photo_key: photoKey,
    photo_url: `/api/v2/photos/${photoKey}`,
    content_type: payload.contentType,
    byte_size: payload.bytes.byteLength,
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
    throw new HttpError(400, "bad_entry", "Invalid photo_key");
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
  const ext = MIME_TO_EXT[meta.content_type] ?? "jpg";
  const datePart = `${meta.uploaded_at.slice(0, 10)}`;
  const asOnIst = istToday(new Date(meta.uploaded_at));
  const obj = (await env.MEDIA_BUCKET.get(`photos/${asOnIst}/${photoKey}.${ext}`)) ??
    (await env.MEDIA_BUCKET.get(`photos/${datePart}/${photoKey}.${ext}`));
  if (obj === null) {
    throw new HttpError(404, "not_found");
  }
  return new Response(obj.body, {
    status: 200,
    headers: {
      "content-type": meta.content_type,
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}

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
