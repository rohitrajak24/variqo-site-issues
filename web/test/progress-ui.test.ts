// @vitest-environment happy-dom
// Daily Site Progress parser, math-typo detector, mobile UI composer & scorecard gallery tests.
import { beforeEach, describe, expect, it } from "vitest";
import { createSiteIssuesApi, type ProgressList } from "../src/client";
import { mountSiteIssuesApp } from "../src/main";
import { calcPct, formatProgressWhatsappText, parseRawProgressText } from "../src/progress-parser";
import { dailyProgressSection } from "../src/progress-view";

const RAW_SAB_SAMPLE = `SAB site progress 06.12.2026
Jai Suraksha, Jai Gunvatta 🙏
Plan for the month/ Plan till date/ Achieved till date/Achieved for the day
SAB (Cr): 52.07/ 52.07/18.39/0.01/(35%)
Activity/Plan FTM/ Ach FTM/ Ach for Day/%achieved
EW -(Cum Lacs): 1.76/ 1.07/ 00/ 60%
CTSB (MT):12191/ 0/ 0/ 0%
WMM (MT): 10951 /4175/0/ 38%
DBM (MT): 6754/ 2087/ 0/ 24%
Segment casting (Nos): 155/ 122/ 0/ 78%
Segment erection(Span): 8/ 4/ 0/ 50%
Re-wall erection(Sqm): 6000/ 3035.04 / 0/ 51%`;

let root: HTMLElement;

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
});

describe("Daily Site Progress parser, composer & scorecard gallery", () => {
  it("parses raw WhatsApp progress messages cleanly and catches % math typos (DBM 24% -> 31%)", () => {
    const res = parseRawProgressText(RAW_SAB_SAMPLE, "2026-12-07");
    expect(res.input.site_name).toBe("SAB");
    expect(res.input.report_date).toBe("2026-12-06");
    expect(res.input.greeting).toBe("Jai Suraksha, Jai Gunvatta");
    expect(res.input.plan_month_cr).toBe(52.07);
    expect(res.input.achieved_till_date_cr).toBe(18.39);
    expect(res.input.achieved_day_cr).toBe(0.01);
    expect(res.parsedCount).toBe(7);
    expect(calcPct(18.39, 52.07)).toBe(35);
    expect(calcPct(2087, 6754)).toBe(31);
    expect(res.corrections.some((c) => c.includes("DBM: 24% -> 31%"))).toBe(true);

    const formatted = formatProgressWhatsappText(res.input);
    expect(formatted).toContain("*DBM (MT):* 2,087 / 6,754 · Today: 0 · *31%*");
    expect(formatted).toContain("Financial (35%)");
  });

  it("renders Daily Progress workspace tab, imports raw text, saves report & sends WhatsApp card", async () => {
    const savedPayloads: unknown[] = [];
    const sentAuds: string[] = [];
    const initialList: ProgressList = { as_on: "2026-12-07", rows: [] };

    const sec = dailyProgressSection(initialList, true, true, ["SAB"], {
      save: async (input) => {
        savedPayloads.push(input);
        return {
          ...input,
          report_id: "PR_TEST_1",
          financial_pct: calcPct(input.achieved_till_date_cr, input.plan_month_cr),
          whatsapp_text: formatProgressWhatsappText(input),
          card_url: "/api/issues/progress/card?id=PR_TEST_1",
          entered_by: "rohit.rajak@variqo.in",
          entered_utc: "2026-12-07T09:00:00Z",
        };
      },
      reload: () => {},
      sendWhatsapp: async (id, aud) => {
        sentAuds.push(`${id}:${aud}`);
        return {
          status: "dispatched",
          transport: "meta",
          report_id: id,
          audience: aud,
          results: [{ recipient_name: "Rohit", target: "+917903377519", status: "sent", error_detail: "" }],
        };
      },
    });
    root.replaceChildren(sec);

    const form = root.querySelector('form[data-form="site-progress"]') as HTMLFormElement;
    expect(form).not.toBeNull();
    const ta = form.querySelector('textarea[name="raw_paste"]') as HTMLTextAreaElement;
    ta.value = RAW_SAB_SAMPLE;
    (form.querySelector('button[data-action="parse-progress-paste"]') as HTMLButtonElement).click();

    expect((form.querySelector('input[name="site_name"]') as HTMLInputElement).value).toBe("SAB");
    expect((form.querySelector('input[name="report_date"]') as HTMLInputElement).value).toBe("2026-12-06");
    expect(form.querySelector(".correction-banner")?.textContent).toContain("DBM: 24% -> 31%");

    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(savedPayloads.length).toBe(1);

    // Switching workspace mode tab in mountSiteIssuesApp loads Daily Progress gallery
    const parsed = parseRawProgressText(RAW_SAB_SAMPLE, "2026-12-07").input;
    const savedRow = {
      ...parsed,
      report_id: "PR_SAB_06",
      financial_pct: 35,
      whatsapp_text: formatProgressWhatsappText(parsed),
      card_url: "/api/v2/progress/card?id=PR_SAB_06",
      entered_by: "rohit@variqo.in",
      entered_utc: "2026-12-07T09:00:00Z",
    };
    const api = createSiteIssuesApi(async (url) => {
      if (url.endsWith("/auth/me")) {
        return new Response(JSON.stringify({ authenticated: true, auth_mode: "access", member: { email: "rohit@variqo.in", name: "Rohit", role: "admin", allowed_sites: null } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/progress")) {
        return new Response(JSON.stringify({ as_on: "2026-12-07", rows: [savedRow] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/progress/send")) {
        return new Response(JSON.stringify({ status: "dispatched", transport: "meta", report_id: "PR_SAB_06", audience: "self", results: [{ recipient_name: "Rohit", target: "+917903377519", status: "sent", error_detail: "" }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/admin/whatsapp/routes")) return new Response(JSON.stringify({ transport: "meta", channels: [], recent_events: [] }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/admin/members") || url.endsWith("/admin/audit")) return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ as_on: "2026-12-07", site_filter: null, rows: [] }), { status: 200, headers: { "content-type": "application/json" } });
    });

    await mountSiteIssuesApp(root, api);
    (root.querySelector('button[data-mode-tab="progress"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(root.querySelector('[data-progress-card="PR_SAB_06"]')).not.toBeNull();
    expect(root.textContent).toContain("31%");
  });
});
