// Admin-only WhatsApp CEO routing editor, test ping trigger, and instant delivery log.
import type { WhatsappAdminState, WhatsappCcTarget, WhatsappChannel, WhatsappChannelInput, WhatsappTestResult } from "./client";
import { btn, el, sel } from "./dom";
import { entryTable, errorText, field, hideMessage, messageLine, noData, setValue, showMessage, valueOf } from "./forms-common";

const TRANSPORT_LABELS: Readonly<Record<string, string>> = {
  queue: "Route A: 1-QR Office-SIM Bridge (Queue)",
  bridge: "Route A: Bridge Webhook (Push)",
  meta: "Route B: Official Meta Cloud API",
  off: "Shadow / Off (Logged Only)",
};

function formatIstShort(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) {
    return iso;
  }
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(dt);
  } catch {
    return iso;
  }
}

function parseCcField(raw: string): WhatsappCcTarget[] {
  const out: WhatsappCcTarget[] = [];
  for (const part of raw.split(",")) {
    const clean = part.trim();
    if (clean === "") {
      continue;
    }
    const colon = clean.lastIndexOf(":");
    if (colon <= 0) {
      throw new Error(`Invalid CC entry '${clean}'. Use Name:+91... or Name:123456@g.us`);
    }
    const name = clean.slice(0, colon).trim();
    const target = clean.slice(colon + 1).trim();
    if (name === "" || target === "") {
      throw new Error(`Invalid CC entry '${clean}'.`);
    }
    out.push({ name, target });
  }
  return out;
}

function formatCcField(list: readonly WhatsappCcTarget[]): string {
  return list.map((c) => `${c.name}:${c.target}`).join(", ");
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function loadChannelIntoForm(form: HTMLFormElement, ch: WhatsappChannel): void {
  setValue(form, "channel_key", ch.channel_key);
  setValue(form, "ceo_name", ch.ceo_name);
  setValue(form, "ceo_target", ch.ceo_target);
  setValue(form, "cc_targets", formatCcField(ch.cc_targets));
  setValue(form, "allowed_sites", ch.allowed_sites.join(", "));
  setValue(form, "active", String(ch.active));
}

function buildChannelForm(
  onSave: (input: WhatsappChannelInput) => Promise<void>,
): { readonly form: HTMLFormElement; readonly msg: HTMLElement } {
  const msg = messageLine();
  const submit = el("button", { type: "submit", class: "btn btn-main" }, ["Save CEO WhatsApp Route"]);
  const activeSel = sel({ name: "active" }, [
    ["1", "Enabled"],
    ["0", "Paused"],
  ]);
  const form = el("form", { class: "entry-form", "data-form": "admin-whatsapp" }, [
    el("h3", {}, ["Configure CEO WhatsApp Target"]),
    field("Channel Key", el("input", { name: "channel_key", type: "text", required: "", placeholder: "ceo_pawan_saluja" })),
    field("CEO Name", el("input", { name: "ceo_name", type: "text", required: "", placeholder: "Mr. Pawan Saluja" })),
    field("CEO Target (+91... or ...@g.us)", el("input", { name: "ceo_target", type: "text", placeholder: "+9198... or 120363...@g.us" })),
    field("CC Targets (Name:Target, ...)", el("input", { name: "cc_targets", type: "text", placeholder: "GM Sir:+9198..." })),
    field("Assigned Sites (comma-separated)", el("input", { name: "allowed_sites", type: "text", placeholder: "SLB, LBG, SAB, NAB" })),
    field("Status", activeSel),
    msg,
    submit,
  ]);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    hideMessage(msg);
    let ccTargets: WhatsappCcTarget[];
    try {
      ccTargets = parseCcField(valueOf(form, "cc_targets"));
    } catch (err) {
      showMessage(msg, errorText(err));
      return;
    }
    const payload: WhatsappChannelInput = {
      channel_key: valueOf(form, "channel_key"),
      ceo_name: valueOf(form, "ceo_name"),
      ceo_target: valueOf(form, "ceo_target"),
      ceo_email: "",
      cc_targets: ccTargets,
      allowed_sites: parseCsvList(valueOf(form, "allowed_sites")),
      active: valueOf(form, "active") === "0" ? 0 : 1,
    };
    submit.disabled = true;
    onSave(payload).then(
      () => {
        submit.disabled = false;
      },
      (err: unknown) => {
        submit.disabled = false;
        showMessage(msg, errorText(err));
      },
    );
  });
  return { form, msg };
}

const WA_STATUS_CLASS: Readonly<Record<string, string>> = {
  sent: "badge badge-low",
  queued: "badge badge-open",
  failed: "badge badge-high",
  blocked_leak: "badge badge-high",
  dead_letter: "badge badge-high",
};

function buildDeliveryEventsNode(state: WhatsappAdminState): HTMLElement {
  if (state.recent_events.length === 0) {
    return noData("No instant WhatsApp alerts dispatched yet.");
  }
  const rows = state.recent_events.map((ev) =>
    el("tr", {}, [
      el("td", { class: "num-cell" }, [formatIstShort(ev.occurred_at)]),
      el("td", {}, [el("span", { class: "site-pill" }, [ev.site_name])]),
      el("td", {}, [`${ev.recipient_name} (${ev.target})`]),
      el("td", {}, [ev.action_type]),
      el("td", {}, [el("span", { class: WA_STATUS_CLASS[ev.status] ?? "badge badge-open" }, [`${ev.status} · ${ev.transport}`])]),
      el("td", {}, [ev.error_detail || ev.provider_msg_id || "-"]),
    ]),
  );
  return entryTable(
    "Recent WhatsApp Delivery Events",
    "Instant Web-Save -> CEO WhatsApp queue & delivery receipts",
    ["When (IST)", "Site", "Recipient", "Trigger", "Status", "Receipt / Error"],
    rows,
  );
}

const DEFAULT_GM_NAME = "Mr. Rakesh More";

function mergeGmTarget(ccTargets: readonly WhatsappCcTarget[], gmTarget: string): WhatsappCcTarget[] {
  const filtered = ccTargets.filter((c) => c.name.trim().toLowerCase() !== DEFAULT_GM_NAME.toLowerCase() && c.target !== gmTarget);
  return [{ name: DEFAULT_GM_NAME, target: gmTarget }, ...filtered];
}

function buildGmBulkBar(
  state: WhatsappAdminState,
  msg: HTMLElement,
  saveChannel: (input: WhatsappChannelInput) => Promise<void>,
  reload: () => Promise<void>,
): HTMLElement {
  const gmInput = el("input", {
    name: "gm_all_target",
    type: "text",
    placeholder: "+91... (if using 1-to-1 Direct mode)",
    autocomplete: "off",
  });
  const applyBtn = btn(
    "btn",
    ["Add GM Planning to All Channels"],
    () => {
      hideMessage(msg);
      const target = gmInput.value.trim();
      if (target === "") {
        showMessage(msg, "Enter GM Planning's +91... WhatsApp number to CC all channels.");
        return;
      }
      applyBtn.disabled = true;
      Promise.all(
        state.channels.map((ch) =>
          saveChannel({
            channel_key: ch.channel_key,
            ceo_name: ch.ceo_name,
            ceo_target: ch.ceo_target,
            ceo_email: ch.ceo_email ?? "",
            cc_targets: mergeGmTarget(ch.cc_targets, target),
            allowed_sites: [...ch.allowed_sites],
            active: ch.active,
          }),
        ),
      )
        .then(() => reload())
        .catch((err: unknown) => {
          applyBtn.disabled = false;
          showMessage(msg, errorText(err));
        });
    },
    { "data-action": "gm-add-all" },
  );
  return el("div", { class: "form-toolbar" }, [
    field(`GM Planning (${DEFAULT_GM_NAME}) — auto-included in every group; optional 1-to-1 CC for all CEOs`, gmInput),
    applyBtn,
  ]);
}

function buildChannelRow(
  ch: WhatsappChannel,
  form: HTMLFormElement,
  msg: HTMLElement,
  testStatus: HTMLElement,
  handlers: {
    readonly saveChannel?: (input: WhatsappChannelInput) => Promise<void>;
    readonly sendTest?: (channelKey: string) => Promise<WhatsappTestResult>;
    readonly reload: () => Promise<void>;
  },
): HTMLElement {
  const cells: HTMLElement[] = [
    el("td", {}, [ch.ceo_name]),
    el("td", {}, [ch.allowed_sites.join(", ") || "-"]),
    el("td", {}, [ch.ceo_target || "Not set"]),
    el("td", {}, [formatCcField(ch.cc_targets) || "-"]),
    el("td", {}, [ch.active === 1 ? "Enabled" : "Paused"]),
  ];
  const actionBtns: HTMLElement[] = [];
  if (handlers.saveChannel !== undefined) {
    actionBtns.push(btn("btn", ["Edit"], () => loadChannelIntoForm(form, ch), { "data-action": "edit-wa-channel" }));
  }
  if (handlers.sendTest !== undefined) {
    const testBtn = btn(
      "btn",
      ["Send Test"],
      () => {
        hideMessage(msg);
        testBtn.disabled = true;
        handlers
          .sendTest!(ch.channel_key)
          .then(async (res) => {
            testStatus.textContent = `Test dispatched via ${res.transport}: ${res.results.map((r) => `${r.recipient_name}=${r.status}`).join(", ") || "no targets configured"}`;
            testStatus.hidden = false;
            await handlers.reload();
          })
          .catch((err: unknown) => {
            testBtn.disabled = false;
            showMessage(msg, errorText(err));
          });
      },
      { "data-action": "test-wa-channel", "data-channel": ch.channel_key },
    );
    actionBtns.push(testBtn);
  }
  if (actionBtns.length > 0) cells.push(el("td", { class: "issue-actions" }, actionBtns));
  return el("tr", { "data-channel": ch.channel_key }, cells);
}

export function whatsappAdminCard(
  state: WhatsappAdminState,
  handlers: {
    readonly saveChannel?: (input: WhatsappChannelInput) => Promise<void>;
    readonly sendTest?: (channelKey: string) => Promise<WhatsappTestResult>;
    readonly reload: () => Promise<void>;
  },
): HTMLElement {
  const canSave = handlers.saveChannel !== undefined;
  const canAct = canSave || handlers.sendTest !== undefined;
  const { form, msg } = buildChannelForm(async (input) => {
    await handlers.saveChannel?.(input);
    await handlers.reload();
  });
  const testStatus = el("p", { class: "state", hidden: "" });
  const channelRows = state.channels.map((ch) => buildChannelRow(ch, form, msg, testStatus, handlers));
  const channelHeaders = canAct
    ? ["CEO", "Sites", "WhatsApp Target", "CC Targets", "State", "Actions"]
    : ["CEO", "Sites", "WhatsApp Target", "CC Targets", "State"];
  const channelTable =
    channelRows.length > 0
      ? entryTable(
          "CEO WhatsApp Channels",
          "Strict cross-CEO isolated routing — sites cannot overlap across CEOs; GM Planning is included across all groups",
          channelHeaders,
          channelRows,
        )
      : noData("No CEO WhatsApp channels configured yet.");

  const transportLabel = TRANSPORT_LABELS[state.transport] ?? state.transport;
  const kids: HTMLElement[] = [
    el("div", { class: "form-toolbar" }, [
      el("h3", {}, ["WhatsApp Instant CEO Routing"]),
      el("span", { class: "role-badge", "data-wa-transport": state.transport }, [transportLabel]),
    ]),
  ];
  if (canSave) kids.push(buildGmBulkBar(state, msg, handlers.saveChannel!, handlers.reload));
  kids.push(testStatus, channelTable);
  if (canSave) kids.push(form);
  kids.push(buildDeliveryEventsNode(state));
  return el("section", { class: "card form-card", "data-card": "admin-whatsapp" }, kids);
}
