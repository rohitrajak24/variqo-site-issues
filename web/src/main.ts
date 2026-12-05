// Standalone browser entrypoint with sleek header, toast feedback, and collapsible admin drawers.
import { adminMembersCard, auditLogCard, loginCard } from "./auth-views";
import { createSiteIssuesApi, type AuthConfig, type MemberInfo, type SiteIssuesApi } from "./client";
import { btn, el } from "./dom";
import { ApiError, errorText } from "./forms-common";
import { siteIssuesCard } from "./forms-site-issues";
import { whatsappAdminCard } from "./whatsapp-admin-view";

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter((p) => p !== "");
  if (parts.length === 0) return "V";
  if (parts.length === 1) return (parts[0]?.slice(0, 2) ?? "V").toUpperCase();
  return `${parts[0]?.[0] ?? ""}${parts[1]?.[0] ?? ""}`.toUpperCase();
}

function renderHeader(member: MemberInfo, asOn: string, onLogout: () => void): HTMLElement {
  const scopeLabel = member.role === "admin" ? "All Sites (Admin)" : (member.allowedSites ?? []).join(", ") || "No site assigned";
  const badge = el("span", { class: "role-badge" }, [
    el("span", { class: "avatar-dot", "aria-hidden": "true" }, [initialsFor(member.name)]),
    `${member.name} · ${scopeLabel}`,
  ]);
  const signOutBtn = btn("btn btn-ghost", ["Sign Out"], onLogout, { "data-action": "logout" });
  const headerActions: HTMLElement[] = [badge];
  if (member.role === "admin" && typeof window !== "undefined" && window.location.pathname.startsWith("/issues")) {
    headerActions.push(el("a", { class: "btn btn-ghost btn-back", href: "/" }, ["Back to Tools"]));
  }
  headerActions.push(signOutBtn);
  return el("header", { class: "app-header" }, [
    el("div", { class: "brand-wrap" }, [
      el("div", { class: "brand-mark", "aria-hidden": "true" }, ["V"]),
      el("div", {}, [
        el("h1", {}, ["Variqo Site Escalation Tracker"]),
        el("span", { class: "header-sub" }, [
          el("span", { class: "live-dot", "aria-hidden": "true" }),
          `As on ${asOn} · Auto-syncs to CEO WhatsApp`,
        ]),
      ]),
    ]),
    el("div", { class: "header-meta" }, headerActions),
  ]);
}

function adminDrawer(title: string, countText: string, body: HTMLElement): HTMLElement {
  return el("details", { class: "admin-drawer" }, [
    el("summary", { class: "admin-drawer-summary" }, [
      el("span", {}, [title]),
      el("span", { class: "drawer-count" }, [countText]),
    ]),
    el("div", { class: "admin-drawer-body" }, [body]),
  ]);
}

async function renderLoginScreen(
  root: HTMLElement,
  api: SiteIssuesApi,
  reload: () => Promise<void>,
): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const authError = params.get("auth_error");
  let cfg: AuthConfig;
  try {
    cfg = await api.authConfig();
  } catch {
    cfg = { microsoft_enabled: false, passcode_enabled: true, access_enabled: false };
  }
  root.replaceChildren(
    loginCard(cfg, authError, async (email, passcode) => {
      await api.login(email, passcode);
      await reload();
    }),
  );
}

function appendAdminDrawers(
  nodes: HTMLElement[],
  members: readonly import("./client").MemberInfo[],
  whatsappState: import("./client").WhatsappAdminState | null,
  auditLogs: readonly import("./client").AuditLogEntry[],
  api: SiteIssuesApi,
  render: () => Promise<void>,
): void {
  nodes.push(
    adminDrawer(
      "Team Access & Assigned Sites",
      `${members.length} members`,
      adminMembersCard(members, async (input) => {
        await api.saveMember(input);
        await render();
      }),
    ),
  );
  if (whatsappState !== null) {
    nodes.push(
      adminDrawer(
        "WhatsApp Instant CEO Routing & Delivery Log",
        `${whatsappState.channels.length} CEOs · ${whatsappState.recent_events.length} events`,
        whatsappAdminCard(whatsappState, {
          saveChannel: (input) => api.saveWhatsappChannel(input).then(() => undefined),
          sendTest: (channelKey) => api.sendWhatsappTest(channelKey),
          reload: () => render(),
        }),
      ),
    );
  }
  nodes.push(adminDrawer("Employee Activity & Edit Log", `${auditLogs.length} entries`, auditLogCard(auditLogs)));
}

function defaultSitesFor(member: MemberInfo): readonly string[] {
  return member.assignedSites ?? member.allowedSites ?? [];
}

export async function mountSiteIssuesApp(
  root: HTMLElement,
  api: SiteIssuesApi = createSiteIssuesApi(),
  onAccessLogout: () => void = () => window.location.assign("/cdn-cgi/access/logout"),
): Promise<void> {
  let pendingNotice: string | null = null;

  const render = async (): Promise<void> => {
    root.replaceChildren(el("p", { class: "state" }, ["Loading site issues..."]));
    let member: MemberInfo;
    try {
      member = await api.me();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await renderLoginScreen(root, api, render);
        return;
      }
      root.replaceChildren(el("p", { class: "state-error", role: "alert" }, [errorText(err)]));
      return;
    }

    try {
      const canEnter = member.role === "admin" || (member.role === "editor" && (member.allowedSites?.length ?? 0) > 0);
      const [list, members, whatsappState, auditLogs] = await Promise.all([
        api.list(),
        member.role === "admin" ? api.listMembers() : Promise.resolve([]),
        member.role === "admin" ? api.getWhatsappAdmin() : Promise.resolve(null),
        member.role === "admin" ? api.listAuditLogs() : Promise.resolve([]),
      ]);
      const header = renderHeader(member, list.as_on, () => {
        if (member.authMode === "access") {
          onAccessLogout();
          return;
        }
        void api.logout().then(() => render());
      });
      const issuesCard = siteIssuesCard(
        list,
        canEnter,
        {
          save: (entry) => api.save(entry),
          reload: (notice) => {
            pendingNotice = notice ?? null;
            void render();
          },
        },
        member.role === "admin" ? null : member.allowedSites,
        defaultSitesFor(member),
      );
      const nodes: HTMLElement[] = [header];
      if (pendingNotice !== null) {
        nodes.push(el("div", { class: "toast-ok", role: "status", "data-toast": "save-ok" }, [pendingNotice]));
        pendingNotice = null;
      }
      nodes.push(issuesCard);
      if (member.role === "admin") {
        appendAdminDrawers(nodes, members, whatsappState, auditLogs, api, render);
      }
      root.replaceChildren(...nodes);
    } catch (err) {
      root.replaceChildren(el("p", { class: "state-error", role: "alert" }, [errorText(err)]));
    }
  };
  await render();
}

const target = document.getElementById("app");
if (target !== null) {
  void mountSiteIssuesApp(target);
}
