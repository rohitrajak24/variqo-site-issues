// API client for the standalone Worker endpoints under /api/v2/forms/site_issues.
import { ApiError } from "./forms-common";
import { parseSiteIssueList, parseSiteIssueSaved, type SiteIssueInput, type SiteIssueList, type SiteIssueRow } from "./site-issues-schema";

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface SiteIssuesApi {
  readonly list: (site?: string, includeResolved?: boolean) => Promise<SiteIssueList>;
  readonly save: (entry: SiteIssueInput) => Promise<SiteIssueRow>;
}

async function callApi<T>(
  fetcher: Fetcher,
  path: string,
  method: "GET" | "POST",
  parse: (body: unknown) => T,
  body?: unknown,
): Promise<T> {
  const res = await fetcher(`/api/v2${path}`, {
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let payload: unknown;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const obj = typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {};
    const code = typeof obj["error"] === "string" ? obj["error"] : `http_${res.status}`;
    const detail = typeof obj["detail"] === "string" ? obj["detail"] : undefined;
    throw new ApiError(res.status, code, detail);
  }
  return parse(payload);
}

export function createSiteIssuesApi(fetcher: Fetcher = (u, init) => fetch(u, init)): SiteIssuesApi {
  return {
    list: (site?: string, includeResolved = false) => {
      const qs = new URLSearchParams();
      if (site) {
        qs.set("site", site);
      }
      if (includeResolved) {
        qs.set("include_resolved", "1");
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return callApi(fetcher, `/forms/site_issues${suffix}`, "GET", parseSiteIssueList);
    },
    save: (entry: SiteIssueInput) => callApi(fetcher, "/forms/site_issues", "POST", parseSiteIssueSaved, entry),
  };
}
