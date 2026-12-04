// Mobile-friendly Sign-In screen & Admin Team Access card.
import type { MemberInfo, MemberInput, MemberRole } from "./client";
import { el, sel } from "./dom";
import { entryTable, errorText, field, hideMessage, messageLine, setValue, showMessage, valueOf } from "./forms-common";

export function loginCard(
  onLogin: (email: string, passcode: string) => Promise<void>,
): HTMLElement {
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
  return el("section", { class: "card login-card", "data-card": "login" }, [
    el("h1", {}, ["Variqo Site Escalation Tracker"]),
    el("p", { class: "state" }, [
      "Internal portal for Site Team & Head Office input (CEOs receive automated WhatsApp briefings).",
    ]),
    form,
  ]);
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
    el("h3", {}, ["Team Access"]),
    field("Work Email", el("input", { name: "email", type: "email", required: "", autocomplete: "off" })),
    field("Full Name", el("input", { name: "name", type: "text", required: "", autocomplete: "off" })),
    field("Role", roleSel),
    msg,
    save,
  ]);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    hideMessage(msg);
    const email = valueOf(form, "email");
    const name = valueOf(form, "name");
    const role = (valueOf(form, "role") || "editor") as MemberRole;
    if (email === "" || name === "") {
      showMessage(msg, "Email and name are required.");
      return;
    }
    save.disabled = true;
    onSaveMember({ email, name, role, active: 1 }).then(
      () => {
        setValue(form, "email", "");
        setValue(form, "name", "");
      },
      (err: unknown) => {
        save.disabled = false;
        showMessage(msg, errorText(err));
      },
    );
  });
  const rows = members.map((m) =>
    el("tr", {}, [el("td", {}, [m.email]), el("td", {}, [m.name]), el("td", {}, [m.role])]),
  );
  const table = entryTable("Authorized team members", "Active team members who can sign in with the team passcode", ["Email", "Name", "Role"], rows);
  return el("section", { class: "card form-card", "data-card": "admin-members" }, [table, form]);
}
