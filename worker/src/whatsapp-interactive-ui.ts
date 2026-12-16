// Shared Meta Cloud API interactive buttons, list menus, media senders, and friendly first-name helper.
import type { KeyFetcher, WorkerEnv } from "./auth";
import { deliverWhatsappDirect, normalizeTransport, type DirectWhatsappOutcome } from "./whatsapp-dispatch";
import { fetchWithMetaRetry, resolveMetaConfig, uploadMetaMedia, type WhatsappMediaAttachment } from "./whatsapp-meta";
import { isWithinFreeWindow } from "./whatsapp-session";

export interface QuickReplyButton {
  readonly id: string;
  readonly title: string;
}

export interface ListMenuRow {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
}

export function firstName(raw: string): string {
  const clean = raw.replace(/^(mr|mrs|ms|dr|shri)\.?\s+/i, "").trim();
  const tok = clean.split(/\s+/)[0] ?? "";
  return tok || "there";
}

export async function postMetaRaw(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  payload: Record<string, unknown>,
): Promise<{ readonly ok: boolean; readonly wamid: string }> {
  if (normalizeTransport(env.WHATSAPP_TRANSPORT) !== "meta") {
    return { ok: false, wamid: "" };
  }
  const cfg = resolveMetaConfig(env);
  if (cfg === null || phone.trim() === "" || phone.endsWith("@g.us")) {
    return { ok: false, wamid: "" };
  }
  try {
    const res = await fetchWithMetaRetry(fetcher, `https://graph.facebook.com/${cfg.version}/${cfg.phoneId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: phone.replace(/^\+/, ""), ...payload }),
    });
    if (!res.ok) return { ok: false, wamid: "" };
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const msgs = Array.isArray(body["messages"]) ? (body["messages"] as Array<Record<string, unknown>>) : [];
    const wamid = typeof msgs[0]?.["id"] === "string" ? msgs[0]["id"] : "";
    return { ok: true, wamid };
  } catch {
    return { ok: false, wamid: "" };
  }
}

export async function sendNativeText(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  body: string,
): Promise<{ readonly ok: boolean; readonly wamid: string }> {
  return postMetaRaw(env, fetcher, phone, {
    type: "text",
    text: { body: body.slice(0, 4000) },
  });
}

export async function sendInteractiveButtons(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  opts: { readonly body: string; readonly buttons: readonly QuickReplyButton[]; readonly footer?: string },
): Promise<{ readonly ok: boolean; readonly wamid: string }> {
  const btns = opts.buttons.slice(0, 3).map((b) => ({
    type: "reply",
    reply: { id: b.id.slice(0, 256), title: b.title.slice(0, 20) },
  }));
  if (btns.length === 0) return sendNativeText(env, fetcher, phone, opts.body);
  const interactive: Record<string, unknown> = {
    type: "button",
    body: { text: opts.body.slice(0, 1024) },
    action: { buttons: btns },
  };
  if (opts.footer !== undefined && opts.footer.trim() !== "") {
    interactive["footer"] = { text: opts.footer.trim().slice(0, 60) };
  }
  return postMetaRaw(env, fetcher, phone, { type: "interactive", interactive });
}

export async function sendInteractiveList(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  opts: {
    readonly header?: string;
    readonly body: string;
    readonly buttonText: string;
    readonly sectionTitle: string;
    readonly rows: readonly ListMenuRow[];
  },
): Promise<{ readonly ok: boolean; readonly wamid: string }> {
  const rows = opts.rows.slice(0, 10).map((r) => ({
    id: r.id.slice(0, 200),
    title: r.title.slice(0, 24),
    ...(r.description !== undefined && r.description !== "" ? { description: r.description.slice(0, 72) } : {}),
  }));
  if (rows.length === 0) return sendNativeText(env, fetcher, phone, opts.body);
  const interactive: Record<string, unknown> = {
    type: "list",
    body: { text: opts.body.slice(0, 1024) },
    action: {
      button: opts.buttonText.slice(0, 20),
      sections: [{ title: opts.sectionTitle.slice(0, 24), rows }],
    },
  };
  if (opts.header !== undefined && opts.header.trim() !== "") {
    interactive["header"] = { type: "text", text: opts.header.trim().slice(0, 60) };
  }
  return postMetaRaw(env, fetcher, phone, { type: "interactive", interactive });
}

export async function sendNativeMedia(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  phone: string,
  media: { readonly bytes: Uint8Array; readonly mimeType: string; readonly filename: string },
  caption: string,
): Promise<{ readonly ok: boolean; readonly wamid: string }> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null || normalizeTransport(env.WHATSAPP_TRANSPORT) !== "meta") {
    return { ok: false, wamid: "" };
  }
  const kind: "image" | "document" = media.mimeType.startsWith("image/") ? "image" : "document";
  const up = await uploadMetaMedia(cfg, { bytes: media.bytes, mimeType: media.mimeType, filename: media.filename || "file", kind }, fetcher);
  if (!up.ok) return { ok: false, wamid: "" };
  if (media.mimeType.startsWith("audio/")) {
    return postMetaRaw(env, fetcher, phone, { type: "audio", audio: { id: up.mediaId } });
  }
  if (media.mimeType.startsWith("image/")) {
    return postMetaRaw(env, fetcher, phone, { type: "image", image: { id: up.mediaId, caption: caption.slice(0, 1024) } });
  }
  return postMetaRaw(env, fetcher, phone, {
    type: "document",
    document: { id: up.mediaId, filename: media.filename || "attachment", caption: caption.slice(0, 1024) },
  });
}

export async function fetchMetaMediaBytes(
  env: WorkerEnv,
  fetcher: KeyFetcher,
  mediaId: string,
  fallbackName: string,
  fallbackMime: string,
): Promise<{ readonly bytes: Uint8Array; readonly mimeType: string; readonly filename: string } | null> {
  const cfg = resolveMetaConfig(env);
  if (cfg === null || mediaId.trim() === "") return null;
  const metaRes = await fetcher(`https://graph.facebook.com/${cfg.version}/${mediaId}`, {
    headers: { authorization: `Bearer ${cfg.token}` },
  });
  if (!metaRes.ok) return null;
  const metaJson = (await metaRes.json().catch(() => ({}))) as Record<string, unknown>;
  const url = typeof metaJson["url"] === "string" ? metaJson["url"] : "";
  if (url === "") return null;
  const binRes = await fetcher(url, { headers: { authorization: `Bearer ${cfg.token}` } });
  if (!binRes.ok) return null;
  const bytes = new Uint8Array(await binRes.arrayBuffer());
  const mimeType = fallbackMime || binRes.headers.get("content-type") || "application/octet-stream";
  const filename = fallbackName || `media_${mediaId}`;
  return { bytes, mimeType, filename };
}

export async function sendSmartInteractiveOrTemplate(
  env: WorkerEnv,
  opts: {
    readonly refId: string;
    readonly siteName: string;
    readonly channelKey: string;
    readonly recipientName: string;
    readonly recipientRole: "ceo" | "cc" | "internal";
    readonly target: string;
    readonly messageText: string;
    readonly templateParams: readonly string[];
    readonly templateName: string;
    readonly buttons?: readonly QuickReplyButton[];
    readonly mediaAttachment?: WhatsappMediaAttachment;
    readonly otherCeoSites?: readonly string[];
  },
  fetcher: KeyFetcher,
  now: Date,
): Promise<DirectWhatsappOutcome & { readonly usedFreeWindow: boolean }> {
  const transport = normalizeTransport(env.WHATSAPP_TRANSPORT);
  if (transport === "meta" && opts.target.trim() !== "" && !opts.target.endsWith("@g.us")) {
    const freeOk = await isWithinFreeWindow(env.DB_ISSUES, opts.target, now);
    if (freeOk) {
      if (opts.mediaAttachment !== undefined) {
        const mediaRes = await sendNativeMedia(env, fetcher, opts.target, opts.mediaAttachment, opts.messageText);
        if (mediaRes.ok) {
          if (opts.buttons !== undefined && opts.buttons.length > 0) {
            await sendInteractiveButtons(env, fetcher, opts.target, { body: "Choose an action:", buttons: opts.buttons });
          }
          return { status: "sent", transport, providerMsgId: mediaRes.wamid, errorDetail: "", usedFreeWindow: true };
        }
      } else if (opts.buttons !== undefined && opts.buttons.length > 0) {
        const btnRes = await sendInteractiveButtons(env, fetcher, opts.target, { body: opts.messageText, buttons: opts.buttons });
        if (btnRes.ok) {
          return { status: "sent", transport, providerMsgId: btnRes.wamid, errorDetail: "", usedFreeWindow: true };
        }
      } else {
        const txtRes = await sendNativeText(env, fetcher, opts.target, opts.messageText);
        if (txtRes.ok) {
          return { status: "sent", transport, providerMsgId: txtRes.wamid, errorDetail: "", usedFreeWindow: true };
        }
      }
    }
  }
  const res = await deliverWhatsappDirect(
    env,
    {
      refId: opts.refId,
      siteName: opts.siteName,
      channelKey: opts.channelKey,
      recipientName: opts.recipientName,
      recipientRole: opts.recipientRole,
      target: opts.target,
      messageText: opts.messageText,
      templateParams: opts.templateParams,
      templateName: opts.templateName,
      ...(opts.mediaAttachment === undefined ? {} : { mediaAttachment: opts.mediaAttachment }),
      otherCeoSites: opts.otherCeoSites ?? [],
    },
    fetcher,
    now,
  );
  return { ...res, usedFreeWindow: false };
}
