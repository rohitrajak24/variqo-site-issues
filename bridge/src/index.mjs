// Route A 1-QR Office-SIM WhatsApp Bridge using @whiskeysockets/baileys.
// Session keys stay strictly outside git (default %LOCALAPPDATA%\variqo-site-issues\bridge-auth).
import http from "node:http";
import os from "node:os";
import path from "node:path";
import makeWASocket, { DisconnectReason, fetchLatestBaileysVersion, useMultiFileAuthState } from "@whiskeysockets/baileys";
import pino from "pino";
import qrcode from "qrcode-terminal";
import { pollAndDeliverOnce, toWhatsappJid } from "./format.mjs";

const DEFAULT_API_URL = "https://tools.variqo.in/api/issues";
const LIST_GROUPS_ONLY = process.argv.includes("--list-groups");

function resolveAuthDir() {
  if (process.env.BRIDGE_AUTH_DIR && process.env.BRIDGE_AUTH_DIR.trim() !== "") {
    return process.env.BRIDGE_AUTH_DIR.trim();
  }
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), ".variqo-site-issues");
  return path.join(base, "variqo-site-issues", "bridge-auth");
}

function buildRunnerHeaders() {
  const token = (process.env.VARIQO_RUNNER_TOKEN || "").trim();
  if (!token && !LIST_GROUPS_ONLY) {
    throw new Error("VARIQO_RUNNER_TOKEN environment variable is required to poll /runner/outbox.");
  }
  const headers = { "x-variqo-runner-token": token };
  const cid = (process.env.VARIQO_ACCESS_CLIENT_ID || "").trim();
  const csec = (process.env.VARIQO_ACCESS_CLIENT_SECRET || "").trim();
  if (cid && csec) {
    headers["CF-Access-Client-Id"] = cid;
    headers["CF-Access-Client-Secret"] = csec;
  }
  return headers;
}

function startPushHttpServer(getSocket) {
  const rawPort = (process.env.BRIDGE_HTTP_PORT || "").trim();
  if (!rawPort) {
    return;
  }
  const port = Number(rawPort);
  const expectedToken = (process.env.WHATSAPP_BRIDGE_TOKEN || "").trim();
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/send") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    if (expectedToken && req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const sock = getSocket();
      if (!sock) {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "whatsapp_not_connected" }));
        return;
      }
      const jid = toWhatsappJid(body.target);
      const sent = await sock.sendMessage(jid, { text: String(body.text || "") });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "sent", message_id: sent?.key?.id ?? "" }));
    } catch (err) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`[bridge] Optional push webhook listening on http://127.0.0.1:${port}/send`);
  });
}

async function printJoinedGroups(sock) {
  try {
    const groups = await sock.groupFetchAllParticipating();
    const list = Object.values(groups || {});
    console.log(`\n=== Joined WhatsApp Groups (${list.length}) ===`);
    for (const g of list.sort((a, b) => String(a.subject).localeCompare(String(b.subject)))) {
      console.log(`  ${g.subject}  ->  ${g.id}`);
    }
    console.log("==============================================\n");
  } catch (err) {
    console.warn("[bridge] Could not list groups:", err instanceof Error ? err.message : String(err));
  }
}

async function start() {
  const authDir = resolveAuthDir();
  const apiUrl = (process.env.API_URL || DEFAULT_API_URL).trim();
  const pollMs = Math.max(2000, Number(process.env.POLL_INTERVAL_MS || "5000"));
  const runnerHeaders = buildRunnerHeaders();
  let activeSock = null;
  let pollTimer = null;
  let polling = false;

  if (!LIST_GROUPS_ONLY) {
    startPushHttpServer(() => activeSock);
  }

  async function connect() {
    const { state, saveCreds } = await useMultiFileAuthState(authDir);
    const { version } = await fetchLatestBaileysVersion();
    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: "silent" }),
      markOnlineOnConnect: false,
    });

    sock.ev.on("creds.update", saveCreds);
    sock.ev.on("connection.update", async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        console.log("\n[bridge] Scan this QR code once with your dedicated Office-SIM WhatsApp -> Linked Devices:");
        qrcode.generate(qr, { small: true });
      }
      if (connection === "open") {
        activeSock = sock;
        console.log(`[bridge] WhatsApp connected! Auth stored at ${authDir}`);
        await printJoinedGroups(sock);
        if (LIST_GROUPS_ONLY) {
          process.exit(0);
        }
        if (pollTimer === null) {
          const runPoll = async () => {
            if (polling || !activeSock) return;
            polling = true;
            try {
              const summary = await pollAndDeliverOnce({
                apiUrl,
                headers: runnerHeaders,
                sendMessage: (jid, text) => activeSock.sendMessage(jid, { text }),
              });
              if (summary.polled > 0) {
                console.log(`[bridge] Delivered ${summary.sent}/${summary.polled} queued messages (failed=${summary.failed})`);
              }
            } catch (err) {
              console.error("[bridge] Poll error:", err instanceof Error ? err.message : String(err));
            } finally {
              polling = false;
            }
          };
          void runPoll();
          pollTimer = setInterval(() => void runPoll(), pollMs);
        }
      } else if (connection === "close") {
        activeSock = null;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        console.warn(`[bridge] Connection closed (code=${statusCode ?? "unknown"}, loggedOut=${loggedOut})`);
        if (loggedOut) {
          console.error(`[bridge] Session logged out. Delete '${authDir}' and restart to scan a fresh QR.`);
          process.exit(1);
        }
        setTimeout(() => void connect(), 3000);
      }
    });
  }

  await connect();
}

start().catch((err) => {
  console.error("[bridge] Fatal startup error:", err);
  process.exit(1);
});
