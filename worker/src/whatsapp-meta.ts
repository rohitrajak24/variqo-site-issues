// Meta WhatsApp Cloud API Graph helpers: Media upload (PDF/images/files) and template dispatch.
import type { KeyFetcher, WorkerEnv } from "./auth";

export interface WhatsappMediaAttachment {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly filename: string;
  readonly kind: "document" | "image";
}

export interface MetaSendOutcome {
  readonly ok: boolean;
  readonly retryable: boolean;
  readonly providerMsgId: string;
  readonly errorDetail: string;
}

interface MetaCfg {
  readonly token: string;
  readonly phoneId: string;
  readonly version: string;
  readonly templateName: string;
  readonly templateLang: string;
}

export function resolveMetaConfig(env: WorkerEnv, templateOverride?: string): MetaCfg | null {
  const token = (env.META_WHATSAPP_ACCESS_TOKEN ?? "").trim();
  const phoneId = (env.META_WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  if (token === "" || phoneId === "") {
    return null;
  }
  const tpl = (templateOverride ?? env.META_WHATSAPP_TEMPLATE_NAME ?? "ceo_issue_alert_v1").trim() || "ceo_issue_alert_v1";
  return {
    token,
    phoneId,
    version: (env.META_WHATSAPP_API_VERSION ?? "v21.0").trim() || "v21.0",
    templateName: tpl,
    templateLang: (env.META_WHATSAPP_TEMPLATE_LANG ?? "en").trim() || "en",
  };
}

export function parseMetaSendResponse(status: number, ok: boolean, body: Record<string, unknown>): MetaSendOutcome {
  if (ok) {
    const msgs = Array.isArray(body["messages"]) ? (body["messages"] as Array<Record<string, unknown>>) : [];
    const wamid = typeof msgs[0]?.["id"] === "string" ? msgs[0]["id"] : "";
    return { ok: true, retryable: false, providerMsgId: wamid, errorDetail: "" };
  }
  const rawErr = body["error"];
  const errObj = typeof rawErr === "object" && rawErr !== null ? (rawErr as Record<string, unknown>) : {};
  const detail = typeof errObj["message"] === "string" ? errObj["message"] : `meta_http_${status}`;
  return { ok: false, retryable: status >= 500 || status === 429, providerMsgId: "", errorDetail: detail };
}

export async function fetchWithMetaRetry(
  fetcher: KeyFetcher,
  url: string,
  init: RequestInit,
  maxAttempts = 3,
): Promise<Response> {
  let lastRes: Response | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetcher(url, init);
      lastRes = res;
      if (res.status !== 429 && res.status < 500) return res;
    } catch {
      lastRes = new Response(JSON.stringify({ error: { message: "meta_network_error" } }), {
        status: 503,
        headers: { "content-type": "application/json" },
      });
    }
    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
  }
  return lastRes ?? new Response("{}", { status: 503 });
}

export async function uploadMetaMedia(
  cfg: MetaCfg,
  media: WhatsappMediaAttachment,
  fetcher: KeyFetcher,
): Promise<{ readonly ok: true; readonly mediaId: string } | { readonly ok: false; readonly retryable: boolean; readonly errorDetail: string }> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", media.mimeType);
  const copy = new Uint8Array(media.bytes.byteLength);
  copy.set(media.bytes);
  form.append("file", new Blob([copy.buffer], { type: media.mimeType }), media.filename);

  const res = await fetchWithMetaRetry(fetcher, `https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/media`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}` },
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.ok && typeof body["id"] === "string" && body["id"] !== "") {
    return { ok: true, mediaId: body["id"] };
  }
  const rawErr = body["error"];
  const errObj = typeof rawErr === "object" && rawErr !== null ? (rawErr as Record<string, unknown>) : {};
  const detail = typeof errObj["message"] === "string" ? errObj["message"] : `meta_media_http_${res.status}`;
  return { ok: false, retryable: res.status >= 500 || res.status === 429, errorDetail: detail };
}

function buildTemplateComponents(
  templateParams: readonly string[],
  media: WhatsappMediaAttachment | undefined,
  mediaId: string | null,
): Array<Record<string, unknown>> {
  const components: Array<Record<string, unknown>> = [];
  if (media !== undefined && mediaId !== null) {
    if (media.kind === "image") {
      components.push({ type: "header", parameters: [{ type: "image", image: { id: mediaId } }] });
    } else {
      components.push({ type: "header", parameters: [{ type: "document", document: { id: mediaId, filename: media.filename } }] });
    }
  }
  components.push({
    type: "body",
    parameters: templateParams.map((text) => ({ type: "text", text })),
  });
  return components;
}

export async function dispatchMetaTemplate(
  env: WorkerEnv,
  input: {
    readonly target: string;
    readonly templateParams: readonly string[];
    readonly templateName?: string;
    readonly mediaAttachment?: WhatsappMediaAttachment;
  },
  fetcher: KeyFetcher,
): Promise<MetaSendOutcome> {
  if (input.target.endsWith("@g.us")) {
    return { ok: false, retryable: false, providerMsgId: "", errorDetail: "Meta Cloud API does not support @g.us group JIDs" };
  }
  const cfg = resolveMetaConfig(env, input.templateName);
  if (cfg === null) {
    return { ok: false, retryable: false, providerMsgId: "", errorDetail: "Meta Cloud API token or phone number ID missing" };
  }
  let mediaId: string | null = null;
  if (input.mediaAttachment !== undefined) {
    const up = await uploadMetaMedia(cfg, input.mediaAttachment, fetcher);
    if (!up.ok) {
      return { ok: false, retryable: up.retryable, providerMsgId: "", errorDetail: up.errorDetail };
    }
    mediaId = up.mediaId;
  }
  const components = buildTemplateComponents(input.templateParams, input.mediaAttachment, mediaId);
  const res = await fetchWithMetaRetry(fetcher, `https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: input.target.replace(/^\+/, ""),
      type: "template",
      template: {
        name: cfg.templateName,
        language: { code: cfg.templateLang },
        components,
      },
    }),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return parseMetaSendResponse(res.status, res.ok, body);
}
