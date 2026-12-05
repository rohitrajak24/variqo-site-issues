// Pure WhatsApp JID formatter & outbox poll-and-ack runner for Route A Baileys bridge.

const E164_RE = /^\+[1-9]\d{7,14}$/;
const GROUP_JID_RE = /^[0-9-]{6,32}@g\.us$/;

/**
 * Convert an E.164 phone number (+91...) or WhatsApp group JID (... @g.us) into a Baileys JID.
 * @param {string} target
 * @returns {string}
 */
export function toWhatsappJid(target) {
  const clean = String(target ?? "").trim();
  if (GROUP_JID_RE.test(clean)) {
    return clean;
  }
  if (E164_RE.test(clean)) {
    return `${clean.slice(1)}@s.whatsapp.net`;
  }
  throw new Error(`Invalid WhatsApp target '${clean}' (expected +E164 phone or ...@g.us group JID)`);
}

/**
 * Poll Worker `/runner/outbox`, deliver each item via `sendMessage`, and ACK receipt to `/runner/outbox/ack`.
 */
export async function pollAndDeliverOnce({
  apiUrl,
  headers,
  sendMessage,
  fetcher = fetch,
  log = console.log,
}) {
  const base = apiUrl.replace(/\/+$/, "");
  const res = await fetcher(`${base}/runner/outbox`, { method: "GET", headers });
  if (!res.ok) {
    throw new Error(`Outbox poll failed: HTTP ${res.status}`);
  }
  const data = await res.json();
  const items = Array.isArray(data?.items) ? data.items : [];
  let sentCount = 0;
  let failedCount = 0;

  for (const item of items) {
    let status = "sent";
    let providerMsgId = "";
    let errorDetail = "";
    try {
      const jid = toWhatsappJid(item.target);
      const sent = await sendMessage(jid, item.message_text);
      providerMsgId = String(sent?.key?.id ?? sent?.id ?? "");
      sentCount += 1;
    } catch (err) {
      status = "failed";
      errorDetail = err instanceof Error ? err.message : String(err);
      failedCount += 1;
    }

    const ackRes = await fetcher(`${base}/runner/outbox/ack`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        outbox_id: item.outbox_id,
        status,
        transport: "baileys",
        provider_msg_id: providerMsgId,
        error_detail: errorDetail,
      }),
    });
    if (!ackRes.ok) {
      log(`[bridge] Warning: ack failed for ${item.outbox_id} (HTTP ${ackRes.status})`);
    }
  }
  return { polled: items.length, sent: sentCount, failed: failedCount };
}
