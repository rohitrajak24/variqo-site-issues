// Tests for WhatsApp sender allow-list gate, noise/viral-forward filter, dedup, and Client CC routing.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import type { WorkerEnv } from "../src/auth";
import { handleRequest } from "../src/index";
import { buildRoleLabel } from "../src/whatsapp-sender-gate";

const TEST_ENV = env as unknown as WorkerEnv;
const NOW = new Date("2026-12-16T17:08:00Z");

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("WhatsApp sender gate, noise filter & retry deduplication", () => {
  const gateEnv: WorkerEnv = {
    ...TEST_ENV,
    WHATSAPP_TRANSPORT: "meta",
    EMAIL_TRANSPORT: "resend",
    RESEND_API_KEY: "re_gate_key",
    META_WHATSAPP_ACCESS_TOKEN: "meta_gate_tok",
    META_WHATSAPP_PHONE_NUMBER_ID: "99887766",
    META_APP_SECRET: "meta_gate_sec",
    GM_PLANNING_TARGET: "+919800000099",
    LEADERSHIP_EMAILS: "partner@variqo.in",
  };

  beforeAll(async () => {
    await env.DB_ISSUES.batch([
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("partner@variqo.in", "Partner", "admin", "+919811100001", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO team_members (email, name, role, active, whatsapp_phone, created_at) VALUES (?1, ?2, ?3, 1, ?4, ?5)").bind("site.slb@variqo.in", "Site SLB", "editor", "+919811100002", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR IGNORE INTO member_sites (email, site_name, created_at) VALUES (?1, ?2, ?3)").bind("site.slb@variqo.in", "SLB", NOW.toISOString()),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_channels (channel_key, ceo_name, ceo_target, ceo_email, cc_targets_json, active, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7)").bind(
        "ceo_slb",
        "Mr. Pawan Saluja",
        "+919822200001",
        "pawan@client.example",
        JSON.stringify([{ name: "Suresh ClientCC", target: "+919833300001" }]),
        NOW.toISOString(),
        "partner@variqo.in",
      ),
      env.DB_ISSUES.prepare("INSERT OR REPLACE INTO whatsapp_site_routes (site_name, channel_key, updated_at) VALUES (?1, ?2, ?3)").bind("SLB", "ceo_slb", NOW.toISOString()),
    ]);
  });

  async function sendWebhook(msg: Record<string, unknown>, profileName = ""): Promise<{ status: number; waCalls: Array<{ to: string; body: string }>; emails: Array<{ to: string[]; subject: string; text: string }> }> {
    const waCalls: Array<{ to: string; body: string }> = [];
    const emails: Array<{ to: string[]; subject: string; text: string }> = [];
    const fetcher = async (url: string, init?: RequestInit): Promise<Response> => {
      if (url.includes("graph.facebook.com")) {
        const raw = String(init?.body ?? "{}");
        const parsed = JSON.parse(raw) as { to?: string };
        waCalls.push({ to: parsed.to ?? "", body: raw });
        return new Response(JSON.stringify({ messages: [{ id: `wamid.out.${waCalls.length}` }] }), { status: 200 });
      }
      if (url === "https://api.resend.com/emails") {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { to: string[]; subject: string; text: string };
        emails.push(parsed);
        return new Response(JSON.stringify({ id: "em_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    const payload = JSON.stringify({
      entry: [{ changes: [{ value: { contacts: profileName ? [{ profile: { name: profileName } }] : [], messages: [msg] } }] }],
    });
    const sig = await hmacSha256Hex("meta_gate_sec", payload);
    const res = await handleRequest(
      new Request("https://issues.example/api/v2/whatsapp/webhook", {
        method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${sig}` },
        body: payload,
      }),
      gateEnv,
      { now: () => NOW, keyFetcher: fetcher },
    );
    return { status: res.status, waCalls, emails };
  }

  it("ignores unregistered business/unknown numbers with zero WA/email/D1 writes", async () => {
    for (const msg of [
      { id: "wamid.unk_txt", from: "919966022292", type: "text", text: { body: "Domino's offer" } },
      { id: "wamid.unk_img", from: "919966022292", type: "image", image: { id: "promo_media_1", mime_type: "image/jpeg" } },
      { id: "wamid.unk_uns", from: "919966022292", type: "unsupported" },
    ]) {
      const out = await sendWebhook(msg);
      expect(out.status).toBe(200);
      expect(out.waCalls).toHaveLength(0);
      expect(out.emails).toHaveLength(0);

      const cm = await env.DB_ISSUES.prepare("SELECT COUNT(*) AS cnt FROM client_whatsapp_messages WHERE wa_message_id = ?1").bind(msg.id).first<{ cnt: number }>();
      expect(cm?.cnt).toBe(0);

      const al = await env.DB_ISSUES.prepare("SELECT COUNT(*) AS cnt FROM audit_log WHERE entry_id = ?1").bind(msg.id).first<{ cnt: number }>();
      expect(al?.cnt).toBe(0);
    }
  });

  it("ignores unsupported, reactions, stickers, and viral frequently_forwarded messages from registered users", async () => {
    for (const [msg, expectedAction] of [
      [{ id: "wamid.noise_uns", from: "919822200001", type: "unsupported" }, "whatsapp_unsupported_ignored"],
      [{ id: "wamid.noise_react", from: "919822200001", type: "reaction", reaction: { emoji: "👍" } }, "whatsapp_unsupported_ignored"],
      [{ id: "wamid.noise_stick", from: "919822200001", type: "sticker", sticker: { id: "st_1" } }, "whatsapp_unsupported_ignored"],
      [{ id: "wamid.noise_viral", from: "919822200001", type: "text", context: { frequently_forwarded: true }, text: { body: "Forwarded viral chain" } }, "whatsapp_viral_forward_ignored"],
    ] as const) {
      const out = await sendWebhook({ ...msg }, "Pawan Saluja");
      expect(out.status).toBe(200);
      expect(out.waCalls).toHaveLength(0);
      expect(out.emails).toHaveLength(0);

      const al = await env.DB_ISSUES.prepare("SELECT action FROM audit_log WHERE entry_id = ?1").bind(msg.id).first<{ action: string }>();
      expect(al?.action).toBe(expectedAction);
    }
  });

  it("still forwards normal 1-hop forwarded messages from registered CEOs", async () => {
    const out = await sendWebhook(
      { id: "wamid.fwd_1hop", from: "919822200001", type: "text", context: { forwarded: true, frequently_forwarded: false }, text: { body: "SLB inspection update" } },
      "Pawan Saluja",
    );
    expect(out.status).toBe(200);
    expect(out.waCalls.map((c) => c.to)).toEqual(expect.arrayContaining(["919811100001", "919811100002"]));
  });

  it("forwards registered Client CC messages and deduplicates Meta webhook retries", async () => {
    const first = await sendWebhook({ id: "wamid.cc_dedup_1", from: "919833300001", type: "text", text: { body: "SLB concrete pour delayed" } });
    expect(first.status).toBe(200);
    expect(first.waCalls.map((c) => c.to)).toEqual(expect.arrayContaining(["919811100001", "919811100002"]));
    expect(first.emails).toHaveLength(1);
    expect(first.emails[0]?.text).toContain("Suresh sir (Client Contact (SLB))");

    const retry = await sendWebhook({ id: "wamid.cc_dedup_1", from: "919833300001", type: "text", text: { body: "SLB concrete pour delayed" } });
    expect(retry.status).toBe(200);
    expect(retry.waCalls).toHaveLength(0);
    expect(retry.emails).toHaveLength(0);
  });

  it("labels unregistered role fallback as Unknown Number instead of Client Contact", () => {
    expect(buildRoleLabel("unknown", false, "", [])).toBe("Unknown Number");
    expect(buildRoleLabel("unknown", true, "SLB", ["SLB"])).toBe("Client Contact (SLB)");
  });
});
