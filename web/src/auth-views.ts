// Mobile-friendly Microsoft SSO Sign-In screen & Admin Team Access + Site Assignment card.
import type { AuthConfig, MemberInfo, MemberInput, MemberRole } from "./client";
import { el, sel } from "./dom";
import { entryTable, errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";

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
  const children: HTMLElement[] = [
    el("h1", {}, ["Variqo Site Escalation Tracker"]),
    el("p", { class: "state" }, [
      "Internal portal for Site Team & Head Office input (CEOs receive automated WhatsApp briefings).",
    ]),
  ];
  if (authError !== null && authError !== "") {
    children.push(el("p", { class: "state-error", role: "alert" }, [AUTH_ERRORS[authError] ?? `Sign-in failed (${authError}).`]));
  }
  if (config.microsoft_enabled) {
    children.push(
      el("a", { class: "btn btn-main btn-link", href: "/api/v2/auth/microsoft/start", "data-action": "ms-login" }, [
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

export function adminMembersCard(
  members: readonly MemberInfo[],
  onSaveMember: (input: MemberInput) => Promise<void>,
): HTMLElement {
  const msg = messageLine();
  const save = el("button", { type: "submit", class: "btn btn-main" }, ["Add / Update Member"]);
  const roleSel = sel({ name: "role" }, [
    ["editor", "Site Team (Editor)"],
    ["viewer", "Read-Only (Viewer)"],
    ["admin", "Admin"],
  ]);
  const form = el("form", { class: "entry-form", "data-form": "admin-members" }, [
    el("h3", {}, ["Team Access & Assigned Sites"]),
    field("Work Email", el("input", { name: "email", type: "email", required: "", autocomplete: "off" })),
    field("Full Name", el("input", { name: "name", type: "text", required: "", autocomplete: "off" })),
    field("Role", roleSel),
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
    const allowed_sites = parseSitesCsv(valueOf(form, "allowed_sites"));
    if (email === "" || name === "") {
      showMessage(msg, "Email and name are required.");
      return;
    }
    save.disabled = true;
    onSaveMember({ email, name, role, active: 1, allowed_sites }).then(
      () => {
        setValue(form, "email", "");
        setValue(form, "name", "");
        setValue(form, "allowed_sites", "");
      },
      (err: unknown) => {
        save.disabled = false;
        showMessage(msg, errorText(err));
      },
    );
  });
  const rows = members.map((m) => {
    const sitesText = m.role === "admin" ? "All sites (Admin)" : (m.allowedSites ?? []).join(", ") || "None";
    return el("tr", {}, [el("td", {}, [m.email]), el("td", {}, [m.name]), el("td", {}, [m.role]), el("td", {}, [sitesText])]);
  });
  const table = entryTable(
    "Authorized team members",
    "Site team members can only view and edit their assigned site(s)",
    ["Email", "Name", "Role", "Assigned Sites"],
    rows,
  );
  return el("section", { class: "card form-card", "data-card": "admin-members" }, [table, form]);
}
