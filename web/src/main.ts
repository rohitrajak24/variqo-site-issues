// Standalone browser entrypoint for Variqo Daily Site Escalation Issues.
import { createSiteIssuesApi, type SiteIssuesApi } from "./client";
import { el } from "./dom";
import { errorText } from "./forms-common";
import { siteIssuesCard } from "./forms-site-issues";

export async function mountSiteIssuesApp(root: HTMLElement, api: SiteIssuesApi = createSiteIssuesApi()): Promise<void> {
  const render = async (): Promise<void> => {
    root.replaceChildren(el("p", { class: "state" }, ["Loading open site issues..."]));
    try {
      const list = await api.list();
      const header = el("header", { class: "app-header" }, [
        el("h1", {}, ["Variqo Site Escalation Tracker"]),
        el("span", { class: "state" }, [`As on ${list.as_on}`]),
      ]);
      const card = siteIssuesCard(list, true, {
        save: (entry) => api.save(entry),
        reload: () => {
          void render();
        },
      });
      root.replaceChildren(header, card);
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
