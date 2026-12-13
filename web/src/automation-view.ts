// Executive Site Compliance Strip, 10:00 AM Daily Automation Console, and Urgent Client Replies.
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

function complianceTone(s: SiteComplianceSummary["sites"][number]): "is-green" | "is-red" | "is-amber" {
  const incomplete = s.incomplete_count ?? 0;
  if (s.updated_today && incomplete === 0) return "is-green";
  if (s.stale_count > 0 || s.aged_14_count > 0 || incomplete > 0) return "is-red";
  return "is-amber";
}

function complianceCounts(s: SiteComplianceSummary["sites"][number]): string {
  const parts = [`${s.open_count} open`];
  if (s.high_count > 0) parts.push(`${s.high_count} high`);
  if ((s.held_count ?? 0) > 0) parts.push(`${s.held_count ?? 0} held`);
  if (s.stale_count > 0) parts.push(`${s.stale_count} stale`);
  return parts.join(", ");
}

/** Open issues at a site against the busiest site: high priority in coral, the rest in blue. */
function siteLoadBar(open: number, high: number, peak: number): HTMLElement {
  const bar = el("span", { class: "comp-bar", "aria-hidden": "true" });
  const hi = el("span", { class: "comp-bar-high" });
  const rest = el("span", { class: "comp-bar-rest" });
  hi.style.width = `${(Math.min(high, open) / peak) * 100}%`;
  rest.style.width = `${(Math.max(0, open - high) / peak) * 100}%`;
  bar.append(hi, rest);
  return bar;
}

export function siteComplianceStrip(
  compliance: SiteComplianceSummary,
  onPickSite: (siteName: string) => void,
): HTMLElement {
  const order = { "is-red": 0, "is-amber": 1, "is-green": 2 } as const;
  const sorted = [...compliance.sites].sort((a, b) => order[complianceTone(a)] - order[complianceTone(b)]);
  const peakOpen = Math.max(1, ...sorted.map((s) => s.open_count));
  const tiles = sorted.map((s) => {
    const incomplete = s.incomplete_count ?? 0;
    const tone = complianceTone(s);
    const statusTxt = s.updated_today ? (incomplete > 0 ? `Checked, ${incomplete} incomplete` : "Checked today") : "Not checked yet";
    return btn(
      `comp-chip ${tone}`,
      [
        el("span", { class: "comp-site" }, [s.site_name]),
        el("span", { class: "comp-status" }, [statusTxt]),
        el("span", { class: "comp-meta" }, [complianceCounts(s)]),
        siteLoadBar(s.open_count, s.high_count, peakOpen),
      ],
      () => onPickSite(s.site_name),
      { "data-compliance-site": s.site_name, "aria-label": `${s.site_name}: ${statusTxt}, ${complianceCounts(s)}. Show issues.` },
    );
  });

  const heldTotal = compliance.total_held ?? 0;
  const incTotal = compliance.total_incomplete ?? 0;
  const extras: string[] = [];
  if (incTotal > 0) extras.push(`${incTotal} incomplete`);
  if (heldTotal > 0) extras.push(`${heldTotal} held`);
  if (compliance.total_stale > 0) extras.push(`${compliance.total_stale} stale`);
  return el("section", { class: "compliance-strip", "data-card": "site-compliance" }, [
    el("div", { class: "compliance-head" }, [
      el("h3", {}, ["Sites"]),
      el("span", { class: "compliance-counts" }, [
        `${compliance.updated_today_count} of ${compliance.total_sites} checked${extras.length > 0 ? `, ${extras.join(", ")}` : ""}`,
      ]),
    ]),
    el("div", { class: "compliance-chips" }, tiles.length > 0 ? tiles : [noData("No sites are tracked yet.")]),
  ]);
}

/** Compact list of the latest client WhatsApp replies for the admin Overview. */
export function clientRepliesPreview(messages: readonly ClientWhatsappMessage[], limit: number, onSeeAll: () => void): HTMLElement {
  const latest = messages.slice(0, limit);
  const items = latest.map((m) => {
    const who = m.sender_name || m.sender_phone;
    const role = m.sender_role === "ceo" ? "CEO" : m.sender_role === "gm" ? "GM Planning" : "Client";
    const href = resolveDownloadHref(m.media_url ?? "");
    const kids: HTMLElement[] = [
      el("div", { class: "reply-top" }, [el("strong", {}, [who]), el("span", { class: "reply-role" }, [role]), el("time", { datetime: m.received_at }, [fmtIst(m.received_at)])]),
      el("p", { class: "reply-text" }, [m.message_text || "(no text)"]),
    ];
    if (href !== "") kids.push(el("a", { class: "photo-link-badge", href, target: "_blank", rel: "noopener" }, [m.media_name || "View file"]));
    return el("li", { class: "reply-item" }, kids);
  });
  return el("section", { class: "replies-preview", "data-card": "client-replies-preview" }, [
    el("div", { class: "section-head" }, [
      el("h3", {}, ["Client replies"]),
      messages.length > limit ? btn("btn btn-ghost btn-compact", [`All ${messages.length}`], onSeeAll, { "data-action": "see-all-replies" }) : el("span", {}),
    ]),
    latest.length > 0 ? el("ul", { class: "reply-list" }, items) : noData("No replies from CEOs or GMs yet."),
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
      el("h3", {}, ["Client replies"]),
      noData("No replies from CEOs or GMs yet."),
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
      el("td", { "data-label": "Status" }, [m.forwarded_wa_status || "-"]),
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

function buildScheduleGrid(state: AutomationState, onRun?: (job: AutomationJobType, button: HTMLButtonElement) => void): HTMLElement {
  const jobs: ReadonlyArray<{ readonly job: AutomationJobType; readonly title: string; readonly time: string; readonly desc: string }> = [
    { job: "site_nudge", title: "1. Site & Leadership Nudge", time: state.schedule.site_nudge_ist, desc: "WhatsApp reminder at 09:00 AM to Site Team & Leadership when site issues or daily progress are pending or incomplete." },
    { job: "leadership_digest", title: "2. Leadership Pre-Send Review", time: state.schedule.leadership_digest_ist, desc: "Sends Partner, ED, Projects & Rohit the 09:30 AM preview PDFs (Issues + Progress) before 10:00 AM delivery." },
    { job: "daily_client_brief", title: "3. Client CEO & GM Brief", time: state.schedule.daily_client_brief_ist, desc: "Auto-sends isolated CEO & All-Sites GM Site Issue Sheet + approved Progress Sheet PDFs at 10:00 AM IST." },
  ];
  return el(
    "div",
    { class: "auto-schedule-grid" },
    jobs.map((item) => {
      const kids: HTMLElement[] = [
        el("div", { class: "auto-job-top" }, [el("strong", {}, [item.title]), el("span", { class: "schedule-pill" }, [item.time])]),
        el("p", { class: "auto-job-desc" }, [item.desc]),
      ];
      if (onRun !== undefined) {
        const runBtn = btn("btn btn-main", ["Run Now"], () => onRun(item.job, runBtn), { "data-run-job": item.job });
        kids.push(runBtn);
      }
      return el("div", { class: "auto-job-card" }, kids);
    }),
  );
}

function buildDispatchesTable(state: AutomationState): HTMLElement {
  const waDispatches = state.recent_dispatches.filter((d) => d.channel !== "email");
  if (waDispatches.length === 0) {
    return noData("No scheduled or manual briefs dispatched yet. Click Run Now above to test.");
  }
  const rows = waDispatches.map((d) => {
    const href = resolveDownloadHref(d.pdf_url ?? "");
    const pdfCell = href !== "" ? el("a", { class: "photo-link-badge", href, target: "_blank", rel: "noopener" }, ["Variqo PDF"]) : el("span", {}, ["-"]);
    return el("tr", {}, [
      el("td", { class: "num-cell", "data-label": "When" }, [fmtIst(d.created_at)]),
      el("td", { "data-label": "Scope" }, [d.scope_label]),
      el("td", { "data-label": "Recipient" }, [d.recipient_name]),
      el("td", { class: "num-cell", "data-label": "Issues" }, [`${d.issue_count} open (${d.high_count}H)`]),
      el("td", { "data-label": "Status" }, [el("span", { class: STATUS_BADGE[d.delivery_status] ?? "badge badge-open" }, [`${d.delivery_status} · ${d.transport}`])]),
      el("td", { "data-label": "PDF" }, [pdfCell]),
      el("td", { "data-label": "Note" }, [d.error_detail || d.provider_msg_id || "-"]),
    ]);
  });
  return entryTable("10:00 AM Brief Dispatches & PDF Archive", "Every CEO brief is isolated to that CEO's sites and archived in R2", ["When (IST)", "Scope", "Recipient", "Issues", "Status", "PDF", "Receipt / Note"], rows);
}

export function automationAdminCard(
  state: AutomationState,
  actions: { readonly runJob?: (job: AutomationJobType) => Promise<void>; readonly reload: () => Promise<void> },
): HTMLElement {
  const msg = messageLine();
  const statusLine = el("p", { class: "state", hidden: "" });
  const handleRun =
    actions.runJob === undefined
      ? undefined
      : (job: AutomationJobType, button: HTMLButtonElement): void => {
          hideMessage(msg);
          button.disabled = true;
          button.textContent = "Running...";
          actions
            .runJob!(job)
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
      el("h3", {}, ["10:00 AM Daily Automation & Dispatch Console"]),
      el("div", { class: "auto-transports" }, [
        el("span", { class: "role-badge", "data-auto-wa": state.whatsapp_transport }, [`WhatsApp: ${state.whatsapp_transport}`]),
        el("span", { class: "role-badge" }, [`GM: ${state.gm_planning_name}`]),
      ]),
    ]),
    buildScheduleGrid(state, handleRun),
    msg,
    statusLine,
    buildDispatchesTable(state),
  ]);
}
