import assert from "node:assert/strict";
import test from "node:test";
import { pollAndDeliverOnce, toWhatsappJid } from "../src/format.mjs";

test("toWhatsappJid converts E.164 phones and preserves @g.us group JIDs", () => {
  assert.equal(toWhatsappJid("+919811110001"), "919811110001@s.whatsapp.net");
  assert.equal(toWhatsappJid("120363000000000001@g.us"), "120363000000000001@g.us");
  assert.throws(() => toWhatsappJid("9811110001"), /Invalid WhatsApp target/);
});

test("pollAndDeliverOnce delivers pending outbox items and acks sent/failed", async () => {
  const acks = [];
  const sentMessages = [];
  const fakeFetch = async (url, init) => {
    if (url.endsWith("/runner/outbox")) {
      return new Response(
        JSON.stringify({
          items: [
            { outbox_id: "WO_1", target: "+919811110001", message_text: "Alert 1" },
            { outbox_id: "WO_2", target: "bad-target", message_text: "Alert 2" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    acks.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ status: "recorded" }), { status: 200 });
  };

  const summary = await pollAndDeliverOnce({
    apiUrl: "https://tools.variqo.in/api/issues",
    headers: { "x-variqo-runner-token": "tok" },
    fetcher: fakeFetch,
    sendMessage: async (jid, text) => {
      sentMessages.push({ jid, text });
      return { key: { id: "wa-msg-1" } };
    },
    log: () => {},
  });

  assert.deepEqual(summary, { polled: 2, sent: 1, failed: 1 });
  assert.deepEqual(sentMessages, [{ jid: "919811110001@s.whatsapp.net", text: "Alert 1" }]);
  assert.equal(acks.length, 2);
  assert.deepEqual(acks[0].body, {
    outbox_id: "WO_1",
    status: "sent",
    transport: "baileys",
    provider_msg_id: "wa-msg-1",
    error_detail: "",
  });
  assert.equal(acks[1].body.outbox_id, "WO_2");
  assert.equal(acks[1].body.status, "failed");
});
