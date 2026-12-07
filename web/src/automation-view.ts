// Executive Site Compliance Strip, 11:11 AM Daily Automation Console, and Urgent Client Replies.
import type {
  AutomationJobType,
  AutomationState,
  ClientWhatsappMessage,
  SiteComplianceSummary,
} from "./client";
import { btn, el } from "./dom";
import { entryTable, errorText, hideMessage, messageLine, noData, showMessage } from "./forms-common";

const STATUS_BADGE: Readonly<Record<string, string>> = {
  sent: "badge badge-low",
  queued: "badge badge-open",
  completed: "badge badge-low",
  partial: "badge badge-med",
  failed: "badge badge-high",
  blocked_leak: "badge badge-high",
  skipped_unconfigured: "badge badge-med",
};

function fmtIst(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(dt);
  } catch {
    return iso;
  }
}

export function siteComplianceStrip(
  compliance: SiteComplianceSummary,
  onPickSite: (siteName: string) => void,
): HTMLElement {
  const chips = compliance.sites.map((s) => {
    const incomplete = s.incomplete_count ?? 0;
    const held = s.held_count ?? 0;
    const cls = s.updated_today && incomplete === 0
      ? "comp-chip is-green"
      : s.stale_count > 0 || s.aged_14_count > 0 || incomplete > 0
        ? "comp-chip is-red"
        : "comp-chip is-amber";
    const statusTxt = s.updated_today ? (incomplete > 0 ? `${incomplete} incomplete` : "Updated") : "Pending today";
    const heldTag = held > 0 ? ` · ${held} held` : "";
    return btn(
      cls,
      [
        el("span", { class: "comp-site" }, [s.site_name]),
        el("span", { class: "comp-meta" }, [`${statusTxt} · ${s.open_count} open${s.high_count > 0 ? ` · ${s.high_count}H` : ""}${heldTag}`]),
      ],
      () => onPickSite(s.site_name),
      { "data-compliance-site": s.site_name },
    );
  });

  const heldTotal = compliance.total_held ?? 0;
  const incTotal = compliance.total_incomplete ?? 0;
  return el("section", { class: "card compliance-strip", "data-card": "site-compliance" }, [
    el("div", { class: "compliance-head" }, [
      el("div", { class: "compliance-title-wrap" }, [
        el("h3", {}, ["Leadership Live Visibility (Partner / ED / Projects)"]),
        el("span", { class: "schedule-pill" }, ["09:30 Nudge · 10:00 Review · 11:11 AM Client Send"]),
      ]),
      el("span", { class: "compliance-counts" }, [
        `${compliance.updated_today_count}/${compliance.total_sites} updated · ${incTotal} incomplete · ${heldTotal} held · ${compliance.total_stale} stale`,
      ]),
    ]),
    el("div", { class: "compliance-chips" }, chips.length > 0 ? chips : [noData("No sites tracked yet.")]),
  ]);
}

function resolveDownloadHref(rawUrl: string): string {
  if (rawUrl === "") return "";
  try {
    const u = new URL(rawUrl);
    return u.pathname + u.search;
  } catch {
    return rawUrl;
  }
}

export function clientMessagesCard(messages: readonly ClientWhatsappMessage[]): HTMLElement {
  if (messages.length === 0) {
    return el("section", { class: "card form-card", "data-card": "client-messages" }, [
      el("h3", {}, ["Urgent Client Messages (CEO / GM Replies)"]),
      noData("No incoming client WhatsApp replies received yet."),
    ]);
  }
  const rows = messages.map((m) => {
    const roleTag = m.sender_role === "ceo" ? `CEO (${m.sites_csv})` : m.sender_role === "gm" ? "GM Planning" : "Client";
    const href = resolveDownloadHref(m.media_url ?? "");
    const mediaCell = href !== "" ? el("a", { class: "photo-link-badge", href, target: "_blank", rel: "noopener" }, [m.media_name || "View File"]) : el("span", {}, ["-"]);
    return el("tr", {}, [
      el("td", { class: "num-cell", "data-label": "Received" }, [fmtIst(m.received_at)]),
      el("td", { "data-label": "From" }, [`${m.sender_name || m.sender_phone} · ${roleTag}`]),
      el("td", { "data-label": "Message" }, [m.message_text]),
      el("td", { "data-label": "Attachment" }, [mediaCell]),
      el("td", { "data-label": "Status" }, [`WA: ${m.forwarded_wa_status || "-"} | Email: ${m.forwarded_email_status || "-"}`]),
    ]);
  });
  return el("section", { class: "card form-card urgent-client-card", "data-card": "client-messages" }, [
    entryTable(
      "Urgent Client Messages",
      "Incoming CEO & GM WhatsApp messages auto-escalated to Partner, ED, Projects & Rohit",
      ["Received (IST)", "From", "Message", "Attachment", "Urgent Forward Status"],
      rows,
    ),
  ]);
}

function buildScheduleGrid(state: AutomationState, onRun: (job: AutomationJobType, button: HTMLButtonElement) => void): HTMLElement {
  const jobs: ReadonlyArray<{ readonly job: AutomationJobType; readonly title: string; readonly time: string; readonly desc: string }> = [
    { job: "site_nudge", title: "1. Site & Leadership Nudge", time: state.schedule.site_nudge_ist, desc: "WhatsApp + Email alert to both Site Team & Leadership when a site hasn't updated or has incomplete entries." },
    { job: "leadership_digest", title: "2. Leadership Pre-Send Review", time: state.schedule.leadership_digest_ist, desc: "Sends Partner, ED, Projects & Rohit the 10:00 AM preview PDF + summary before 11:11 AM delivery." },
    { job: "daily_client_brief", title: "3. Client CEO & GM Brief", time: state.schedule.daily_client_brief_ist, desc: "Auto-sends isolated CEO & All-Sites GM Variqo PDF + attachments + formatted WhatsApp brief at 11:11 AM IST." },
  ];
  return el(
    "div",
    { class: "auto-schedule-grid" },
    jobs.map((item) => {
      const runBtn = btn("btn btn-main", ["Run Now"], () => onRun(item.job, runBtn), { "data-run-job": item.job });
      return el("div", { class: "auto-job-card" }, [
        el("div", { class: "auto-job-top" }, [el("strong", {}, [item.title]), el("span", { class: "schedule-pill" }, [item.time])]),
        el("p", { class: "auto-job-desc" }, [item.desc]),
        runBtn,
      ]);
    }),
  );
}

function buildDispatchesTable(state: AutomationState): HTMLElement {
  if (state.recent_dispatches.length === 0) {
    return noData("No scheduled or manual briefs dispatched yet. Click Run Now above to test.");
  }
  const rows = state.recent_dispatches.map((d) => {
    const href = resolveDownloadHref(d.pdf_url ?? "");
    const pdfCell = href !== "" ? el("a", { class: "photo-link-badge", href, target: "_blank", rel: "noopener" }, ["Variqo PDF"]) : el("span", {}, ["-"]);
    return el("tr", {}, [
      el("td", { class: "num-cell", "data-label": "When" }, [fmtIst(d.created_at)]),
      el("td", { "data-label": "Scope" }, [d.scope_label]),
      el("td", { "data-label": "Recipient" }, [`${d.recipient_name} (${d.channel.toUpperCase()})`]),
      el("td", { class: "num-cell", "data-label": "Issues" }, [`${d.issue_count} open (${d.high_count}H)`]),
      el("td", { "data-label": "Status" }, [el("span", { class: STATUS_BADGE[d.delivery_status] ?? "badge badge-open" }, [`${d.delivery_status} · ${d.transport}`])]),
      el("td", { "data-label": "PDF" }, [pdfCell]),
      el("td", { "data-label": "Note" }, [d.error_detail || d.provider_msg_id || "-"]),
    ]);
  });
  return entryTable("11:11 AM Brief Dispatches & PDF Archive", "Every CEO brief is isolated to that CEO's sites and archived in R2", ["When (IST)", "Scope", "Recipient", "Issues", "Status", "PDF", "Receipt / Note"], rows);
}

export function automationAdminCard(
  state: AutomationState,
  actions: { readonly runJob: (job: AutomationJobType) => Promise<void>; readonly reload: () => Promise<void> },
): HTMLElement {
  const msg = messageLine();
  const statusLine = el("p", { class: "state", hidden: "" });
  const handleRun = (job: AutomationJobType, button: HTMLButtonElement): void => {
    hideMessage(msg);
    button.disabled = true;
    button.textContent = "Running...";
    actions
      .runJob(job)
      .then(async () => {
        statusLine.textContent = `Completed '${job}' run at ${new Date().toLocaleTimeString("en-IN")}.`;
        statusLine.hidden = false;
        await actions.reload();
      })
      .catch((err: unknown) => {
        button.disabled = false;
        button.textContent = "Run Now";
        showMessage(msg, errorText(err));
      });
  };
  return el("section", { class: "card form-card", "data-card": "admin-automation" }, [
    el("div", { class: "form-toolbar" }, [
      el("h3", {}, ["11:11 AM Daily Automation & Dispatch Console"]),
      el("div", { class: "auto-transports" }, [
        el("span", { class: "role-badge", "data-auto-wa": state.whatsapp_transport }, [`WhatsApp: ${state.whatsapp_transport}`]),
        el("span", { class: "role-badge", "data-auto-email": state.email_transport }, [`Email: ${state.email_transport}`]),
        el("span", { class: "role-badge" }, [`GM: ${state.gm_planning_name}`]),
      ]),
    ]),
    buildScheduleGrid(state, handleRun),
    msg,
    statusLine,
    buildDispatchesTable(state),
  ]);
}
