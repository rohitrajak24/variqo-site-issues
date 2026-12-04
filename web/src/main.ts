// Standalone browser entrypoint with Sign-In, role-aware editing, and Admin Team Access.
import { adminMembersCard, loginCard } from "./auth-views";
import { createSiteIssuesApi, type MemberInfo, type SiteIssuesApi } from "./client";
import { btn, el } from "./dom";
import { ApiError, errorText } from "./forms-common";
import { siteIssuesCard } from "./forms-site-issues";

function renderHeader(member: MemberInfo, asOn: string, onLogout: () => void): HTMLElement {
  const badge = el("span", { class: "role-badge" }, [`${member.name} (${member.role})`]);
  const signOutBtn = btn("btn", ["Sign Out"], onLogout, { "data-action": "logout" });
  return el("header", { class: "app-header" }, [
    el("div", {}, [
      el("h1", {}, ["Variqo Site Escalation Tracker"]),
      el("span", { class: "state" }, [`As on ${asOn} — Internal Site & HO Input (WhatsApp sync enabled)`]),
    ]),
    el("div", { class: "header-meta" }, [badge, signOutBtn]),
  ]);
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
        root.replaceChildren(
          loginCard(async (email, passcode) => {
            await api.login(email, passcode);
            await render();
          }),
        );
        return;
      }
      root.replaceChildren(el("p", { class: "state-error", role: "alert" }, [errorText(err)]));
      return;
    }

    try {
      const canEnter = member.role === "admin" || member.role === "editor";
      const [list, members] = await Promise.all([
        api.list(),
        member.role === "admin" ? api.listMembers() : Promise.resolve([]),
      ]);
      const header = renderHeader(member, list.as_on, () => {
        if (member.authMode === "access") {
          onAccessLogout();
          return;
        }
        void api.logout().then(() => render());
      });
      const issuesCard = siteIssuesCard(list, canEnter, {
        save: (entry) => api.save(entry),
        reload: () => {
          void render();
        },
      });
      const nodes: HTMLElement[] = [header, issuesCard];
      if (member.role === "admin") {
        nodes.push(
          adminMembersCard(members, async (input) => {
            await api.saveMember(input);
            await render();
          }),
        );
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
