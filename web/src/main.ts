// Standalone browser entrypoint with Microsoft Entra SSO / Passcode fallback and strict per-site lock.
import { adminMembersCard, auditLogCard, loginCard } from "./auth-views";
import { createSiteIssuesApi, type AuthConfig, type MemberInfo, type SiteIssuesApi } from "./client";
import { btn, el } from "./dom";
import { ApiError, errorText } from "./forms-common";
import { siteIssuesCard } from "./forms-site-issues";
import { whatsappAdminCard } from "./whatsapp-admin-view";

function renderHeader(member: MemberInfo, asOn: string, onLogout: () => void): HTMLElement {
  const scopeLabel = member.role === "admin" ? "All Sites (Admin)" : (member.allowedSites ?? []).join(", ") || "No site assigned";
  const badge = el("span", { class: "role-badge" }, [`${member.name} — ${scopeLabel}`]);
  const signOutBtn = btn("btn", ["Sign Out"], onLogout, { "data-action": "logout" });
  const headerActions: HTMLElement[] = [badge];
  if (member.role === "admin" && typeof window !== "undefined" && window.location.pathname.startsWith("/issues")) {
    headerActions.push(el("a", { class: "btn btn-back", href: "/" }, ["Back to Tools"]));
  }
  headerActions.push(signOutBtn);
  return el("header", { class: "app-header" }, [
    el("div", {}, [
      el("h1", {}, ["Variqo Site Escalation Tracker"]),
      el("span", { class: "state" }, [`As on ${asOn} — Internal Site & HO Input (WhatsApp sync enabled)`]),
    ]),
    el("div", { class: "header-meta" }, headerActions),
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

export async function mountSiteIssuesApp(
  root: HTMLElement,
  api: SiteIssuesApi = createSiteIssuesApi(),
  onAccessLogout: () => void = () => window.location.assign("/cdn-cgi/access/logout"),
): Promise<void> {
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
          reload: () => {
            void render();
          },
        },
        member.role === "admin" ? null : member.allowedSites,
      );
      const nodes: HTMLElement[] = [header, issuesCard];
      if (member.role === "admin") {
        nodes.push(
          adminMembersCard(members, async (input) => {
            await api.saveMember(input);
            await render();
          }),
        );
        if (whatsappState !== null) {
          nodes.push(
            whatsappAdminCard(whatsappState, {
              saveChannel: (input) => api.saveWhatsappChannel(input).then(() => undefined),
              sendTest: (channelKey) => api.sendWhatsappTest(channelKey),
              reload: () => render(),
            }),
          );
        }
        nodes.push(auditLogCard(auditLogs));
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
