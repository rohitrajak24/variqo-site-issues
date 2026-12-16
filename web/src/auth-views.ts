// Mobile-friendly Microsoft SSO Sign-In screen & Admin Team Access + WhatsApp Phone Directory.
import type { AuditLogEntry, AuthConfig, MemberInfo, MemberInput, MemberRole } from "./client";
import { btn, el, sel } from "./dom";
import { entryTable, errorText, field, hideMessage, messageLine, noData, setValue, showMessage, valueOf } from "./forms-common";

const AUTH_ERRORS: Readonly<Record<string, string>> = {
  unauthorized_email: "Your Microsoft account email is not assigned to any site yet. Ask your Admin to add it under Team Access.",
  microsoft_denied: "Microsoft sign-in was cancelled or denied.",
  invalid_state: "Sign-in session expired. Please try again.",
};

function passcodeForm(onLogin: (email: string, passcode: string) => Promise<void>): HTMLElement {
  const msg = messageLine();
  const submit = el("button", { type: "submit", class: "btn btn-main" }, ["Sign In"]);
  const form = el("form", { class: "login-form", "data-form": "login" }, [
    field("Work Email", el("input", { name: "email", type: "email", required: "", autocomplete: "username", placeholder: "you@variqo.in" })),
    field("Team Passcode", el("input", { name: "passcode", type: "password", required: "", autocomplete: "current-password" })),
    msg,
    submit,
  ]);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    hideMessage(msg);
    const email = valueOf(form, "email");
    const passcode = valueOf(form, "passcode");
    if (email === "" || passcode === "") {
      showMessage(msg, "Enter both your work email and team passcode.");
      return;
    }
    submit.disabled = true;
    onLogin(email, passcode).catch((err: unknown) => {
      submit.disabled = false;
      showMessage(msg, errorText(err));
    });
  });
  return form;
}

export function loginCard(
  config: AuthConfig,
  authError: string | null,
  onLogin: (email: string, passcode: string) => Promise<void>,
): HTMLElement {
  const brand = el("img", {
    class: "brand-logo brand-logo-login",
    src: "./icons/variqo-logo.png",
    alt: "Variqo",
    width: "120",
    height: "48",
  });
  const children: HTMLElement[] = [
    el("div", { class: "login-brand" }, [brand, el("h1", {}, ["Variqo Site Escalation Tracker"])]),
    el("p", { class: "state" }, [
      "Internal portal for Site Team & Head Office input (CEOs receive automated 10:00 AM WhatsApp briefings).",
    ]),
  ];
  if (authError !== null && authError !== "") {
    children.push(el("p", { class: "state-error", role: "alert" }, [AUTH_ERRORS[authError] ?? `Sign-in failed (${authError}).`]));
  }
  if (config.microsoft_enabled) {
    const apiPrefix = typeof window !== "undefined" && window.location.pathname.startsWith("/issues") ? "/api/issues" : "/api/v2";
    children.push(
      el("a", { class: "btn btn-main btn-link", href: `${apiPrefix}/auth/microsoft/start`, "data-action": "ms-login" }, [
        "Sign in with Microsoft (@variqo.in)",
      ]),
    );
  }
  if (config.passcode_enabled) {
    children.push(passcodeForm(onLogin));
  }
  return el("section", { class: "card login-card", "data-card": "login" }, children);
}

function parseSitesCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function buildMemberForm(onSaveMember: (input: MemberInput) => Promise<void>): HTMLFormElement {
  const msg = messageLine();
  const save = el("button", { type: "submit", class: "btn btn-main" }, ["Add / Update Member"]);
  const roleSel = sel({ name: "role" }, [
    ["editor", "Site Team (Editor)"],
    ["viewer", "Read-Only (Viewer)"],
    ["manager", "Manager (Read-Only All Sites)"],
    ["admin", "Admin"],
  ]);
  const form = el("form", { class: "entry-form", "data-form": "admin-members" }, [
    el("h3", {}, ["Team Access, WhatsApp Numbers & Assigned Sites"]),
    field("Work Email", el("input", { name: "email", type: "email", required: "", autocomplete: "off" })),
    field("Full Name", el("input", { name: "name", type: "text", required: "", autocomplete: "off" })),
    field("Role", roleSel),
    field("WhatsApp Phone (+91... for nudges & urgent alerts)", el("input", { name: "whatsapp_phone", type: "tel", placeholder: "+9198...", autocomplete: "off" })),
    field("Assigned Sites (comma-separated, e.g. LBG, SLB)", el("input", { name: "allowed_sites", type: "text", placeholder: "LBG, SLB", autocomplete: "off" })),
    msg,
    save,
  ]);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    hideMessage(msg);
    const email = valueOf(form, "email");
    const name = valueOf(form, "name");
    const role = (valueOf(form, "role") || "editor") as MemberRole;
    const whatsapp_phone = valueOf(form, "whatsapp_phone");
    const allowed_sites = parseSitesCsv(valueOf(form, "allowed_sites"));
    if (email === "" || name === "") {
      showMessage(msg, "Email and name are required.");
      return;
    }
    save.disabled = true;
    onSaveMember({ email, name, role, active: 1, whatsapp_phone, allowed_sites }).then(
      () => {
        setValue(form, "email", "");
        setValue(form, "name", "");
        setValue(form, "whatsapp_phone", "");
        setValue(form, "allowed_sites", "");
      },
      (err: unknown) => {
        save.disabled = false;
        showMessage(msg, errorText(err));
      },
    );
  });
  return form;
}

function memberSitesLabel(m: MemberInfo): string {
  if (m.role === "admin") return "All sites (Admin)";
  if (m.role === "manager") return "All sites (Read-Only)";
  return (m.allowedSites ?? []).join(", ") || "None";
}

export function adminMembersCard(
  members: readonly MemberInfo[],
  onSaveMember: ((input: MemberInput) => Promise<void>) | null,
): HTMLElement {
  const form = onSaveMember === null ? null : buildMemberForm(onSaveMember);
  const rows = members.map((m) => {
    const cells: HTMLElement[] = [
      el("td", {}, [m.email]),
      el("td", {}, [m.name]),
      el("td", {}, [m.role]),
      el("td", {}, [m.whatsapp_phone || "-"]),
      el("td", {}, [memberSitesLabel(m)]),
    ];
    if (form !== null) {
      const editBtn = btn("btn", ["Edit"], () => {
        setValue(form, "email", m.email);
        setValue(form, "name", m.name);
        setValue(form, "role", m.role);
        setValue(form, "whatsapp_phone", m.whatsapp_phone ?? "");
        setValue(form, "allowed_sites", (m.allowedSites ?? []).join(", "));
        form.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      });
      cells.push(el("td", { class: "issue-actions" }, [editBtn]));
    }
    return el("tr", {}, cells);
  });
  const headers = form !== null
    ? ["Email", "Name", "Role", "WhatsApp", "Assigned Sites", "Edit"]
    : ["Email", "Name", "Role", "WhatsApp", "Assigned Sites"];
  const table = entryTable(
    "Authorized team members",
    "Site team members receive 09:00 AM nudges; Admins receive 09:00 AM compliance, 09:30 AM preview, and urgent client reply alerts",
    headers,
    rows,
  );
  return el("section", { class: "card form-card", "data-card": "admin-members" }, form !== null ? [table, form] : [table]);
}

const AUDIT_LABELS: Readonly<Record<string, string>> = {
  issue_created: "Created issue",
  issue_updated: "Updated issue",
  issue_reopened: "Reopened issue",
  issue_resolved: "Resolved issue",
  issue_deleted: "Deleted issue",
  issue_held: "Held from 10:00 AM",
  issue_released: "Included in 10:00 AM",
  site_issue_saved: "Saved issue",
  progress_saved: "Saved progress",
  progress_approved: "Approved progress",
  progress_held: "Held progress",
  progress_rejected: "Rejected progress",
  progress_deleted: "Deleted progress",
  site_checkin_no_issues: "Checked in (no issues)",
  attachment_uploaded: "Uploaded file",
  member_saved: "Updated access",
  whatsapp_route_saved: "Updated WA route",
  whatsapp_sent: "WA alert sent",
  whatsapp_failed: "WA alert failed",
  whatsapp_blocked_leak: "Blocked WA leak",
  client_message_received: "Client WA reply",
};

const FIELD_LABELS: Readonly<Record<string, string>> = {
  site_name: "Site",
  issue: "Issue",
  criticality: "Priority",
  current_status: "Status",
  action_required: "Action required",
  responsibility: "Responsibility",
  impact: "Impact",
  opened_on: "Start date",
  timeline: "Timeline",
  ceo_name: "CEO",
  gm_planning: "GM",
  photo_key: "Attachment",
  resolved: "Resolved",
  client_hold: "Hold",
};

function formatIstTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }).format(dt);
  } catch {
    return iso;
  }
}

function fmtChangeVal(val: unknown): string {
  if (val === null || val === undefined || val === "") return "empty";
  return typeof val === "string" ? val : typeof val === "number" || typeof val === "boolean" ? String(val) : JSON.stringify(val);
}

function formatFieldChanges(rawChanges: unknown): string {
  if (typeof rawChanges !== "object" || rawChanges === null || Array.isArray(rawChanges)) return "";
  const items: string[] = [];
  for (const [k, pair] of Object.entries(rawChanges as Record<string, unknown>)) {
    if (typeof pair !== "object" || pair === null || Array.isArray(pair)) continue;
    const p = pair as Record<string, unknown>;
    const label = FIELD_LABELS[k] ?? k;
    items.push(`${label}: "${fmtChangeVal(p["from"])}" → "${fmtChangeVal(p["to"])}"`);
  }
  return items.join("; ");
}

function nonEmptyStr(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  return typeof v === "string" ? v : "";
}

function summarizeIssueAudit(obj: Record<string, unknown>): string {
  const parts: string[] = [];
  const changesText = formatFieldChanges(obj["changes"]);
  if (changesText !== "") parts.push(`Changed: ${changesText}`);
  const changedObj = typeof obj["changes"] === "object" && obj["changes"] !== null ? (obj["changes"] as Record<string, unknown>) : null;
  const issueTxt = nonEmptyStr(obj, "issue");
  if (issueTxt !== "" && changedObj?.["issue"] === undefined) parts.push(issueTxt);
  const statusTxt = nonEmptyStr(obj, "current_status");
  if (changesText === "" && statusTxt !== "") parts.push(`Status: ${statusTxt}`);
  const reasonTxt = nonEmptyStr(obj, "reason");
  if (reasonTxt !== "") parts.push(`Reason: ${reasonTxt}`);
  const textTxt = nonEmptyStr(obj, "text");
  if (textTxt !== "") parts.push(textTxt);
  if (typeof obj["role"] === "string") {
    const sites = Array.isArray(obj["allowed_sites"]) ? obj["allowed_sites"].join(", ") : "";
    parts.push(`Role: ${obj["role"]}${sites ? ` (${sites})` : ""}`);
  }
  return parts.join(" | ");
}

function formatAuditDetail(raw: string): string {
  if (raw === "") return "-";
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return raw;
    return summarizeIssueAudit(parsed as Record<string, unknown>) || raw;
  } catch {
    return raw;
  }
}

export function auditLogCard(logs: readonly AuditLogEntry[]): HTMLElement {
  if (logs.length === 0) {
    return el("section", { class: "card form-card", "data-card": "admin-audit" }, [
      el("h3", {}, ["Employee Activity & Edit Log"]),
      noData("No activity logged yet."),
    ]);
  }
  const rows = logs.map((entry) =>
    el("tr", {}, [
      el("td", { class: "num-cell" }, [formatIstTime(entry.occurred_at)]),
      el("td", {}, [entry.actor]),
      el("td", {}, [el("span", { class: "badge badge-open" }, [AUDIT_LABELS[entry.action] ?? entry.action])]),
      el("td", {}, [entry.entry_id]),
      el("td", {}, [formatAuditDetail(entry.detail)]),
    ]),
  );
  const table = entryTable(
    "Employee Activity & Edit Log",
    "Append-only history of every employee edit, hold toggle, resolution, client reply, and access update",
    ["When (IST)", "Employee", "Action", "Target", "Details"],
    rows,
  );
  return el("section", { class: "card form-card", "data-card": "admin-audit" }, [table]);
}
