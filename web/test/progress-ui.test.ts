// @vitest-environment happy-dom
// Daily Site Progress parser, math-typo detector, mobile UI composer & scorecard gallery tests.
import { beforeEach, describe, expect, it } from "vitest";
import { createSiteIssuesApi, type ProgressList } from "../src/client";
import { mountSiteIssuesApp } from "../src/main";
import { calcPct, calcProRataPlanTillDate, formatProgressWhatsappText, parseRawProgressText } from "../src/progress-parser";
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
    expect(res.input.greeting).toBe("");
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
    expect(formatted).not.toContain("Jai Suraksha");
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
    expect(root.querySelector('a[data-action="export-progress-pdf"]')).toBeNull();
    const cardLinks = Array.from(root.querySelectorAll('[data-progress-card="PR_SAB_06"] a')).map((a) => a.textContent?.trim());
    expect(cardLinks).toContain("PDF");
    expect(cardLinks).not.toContain("PNG");
    expect(root.textContent).toContain("31%");
    expect(root.textContent).not.toContain("Jai Suraksha");
    expect(root.querySelector('[data-mobile-nav="true"]')).not.toBeNull();
  });

  it("defaults to yesterday (D-1), switches cleanly to day before (D-2), auto-carries baseline, rolls Day -> FTM live & renders approval/feedback controls", async () => {
    expect(calcProRataPlanTillDate(31, "2026-12-07")).toBe(7);
    expect(calcProRataPlanTillDate(31, "2026-12-06")).toBe(6);

    const priorReport = {
      report_id: "PR_PRIOR",
      site_name: "SAB",
      report_date: "2026-12-05",
      greeting: "",
      plan_month_cr: 31,
      plan_till_date_cr: 5,
      achieved_till_date_cr: 10,
      achieved_day_cr: 0.5,
      activities: [{ name: "WMM", unit: "MT", plan_ftm: 1000, ach_ftm: 400, ach_day: 20 }],
      remarks: "",
      financial_pct: 32,
      whatsapp_text: "",
      card_url: "/api/issues/progress/card?id=PR_PRIOR",
      entered_by: "sab.eng@variqo.in",
      entered_utc: "2026-12-06T09:00:00Z",
      approval_status: "approved" as const,
      reviewed_by: "ED",
      review_feedback: "",
    };
    const yesterdayRejected = {
      ...priorReport,
      report_id: "PR_YEST_REJ",
      site_name: "SLB",
      report_date: "2026-12-07",
      achieved_till_date_cr: 12,
      achieved_day_cr: 1,
      activities: [{ name: "EW", unit: "Cum Lacs", plan_ftm: 10, ach_ftm: 5, ach_day: 1 }],
      approval_status: "rejected" as const,
      reviewed_by: "Partner",
      review_feedback: "Re-check EW qty with survey sheet",
    };

    const reviewedCalls: Array<{ id: string; decision: string; fb: string }> = [];
    const sec = dailyProgressSection({ as_on: "2026-12-08", rows: [priorReport, yesterdayRejected] }, true, true, ["SAB"], {
      save: async (input) => ({ ...input, report_id: "PR_NEW", financial_pct: calcPct(input.achieved_till_date_cr, input.plan_month_cr), whatsapp_text: "", card_url: "", entered_by: "sab.eng@variqo.in", entered_utc: "2026-12-08T03:45:00Z" }),
      reload: () => {},
      reviewProgress: async (id, decision, fb) => {
        reviewedCalls.push({ id, decision, fb });
        return { ...yesterdayRejected, approval_status: decision };
      },
    });
    root.replaceChildren(sec);

    // Logged in on 2026-12-08 -> defaults report_date to 2026-12-07 (Yesterday) and pro-rata Plan Till Date = 7 Cr
    const form = root.querySelector('form[data-form="site-progress"]') as HTMLFormElement;
    const dateInput = form.querySelector('input[name="report_date"]') as HTMLInputElement;
    const chipD1 = form.querySelector('button[data-progress-date-offset="-1"]') as HTMLButtonElement;
    const chipD2 = form.querySelector('button[data-progress-date-offset="-2"]') as HTMLButtonElement;
    expect(dateInput.value).toBe("2026-12-07");
    expect(chipD1.classList.contains("is-active")).toBe(true);
    expect(chipD2.classList.contains("is-active")).toBe(false);
    expect((form.querySelector('input[name="plan_month_cr"]') as HTMLInputElement).value).toBe("31");
    expect((form.querySelector('input[name="plan_till_date_cr"]') as HTMLInputElement).value).toBe("7");
    expect((form.querySelector('input[name="achieved_till_date_cr"]') as HTMLInputElement).value).toBe("10");
    expect(form.querySelector('[data-progress-routing="true"]')?.textContent).toContain("10:00 AM");
    expect(form.querySelector('[data-progress-routing="true"]')?.textContent).not.toContain("11:11");

    // Tap Day before (D-2 = 2026-12-06) -> switches report_date & recalculates pro-rata Plan Till Date = 6 Cr
    chipD2.click();
    expect(dateInput.value).toBe("2026-12-06");
    expect(chipD2.classList.contains("is-active")).toBe(true);
    expect(chipD1.classList.contains("is-active")).toBe(false);
    expect((form.querySelector('input[name="plan_till_date_cr"]') as HTMLInputElement).value).toBe("6");

    // Tap Yesterday (D-1 = 2026-12-07) -> returns to 2026-12-07 & pro-rata = 7 Cr
    chipD1.click();
    expect(dateInput.value).toBe("2026-12-07");
    expect((form.querySelector('input[name="plan_till_date_cr"]') as HTMLInputElement).value).toBe("7");

    // Typing Day qty auto-adds into Ach FTM
    const dayInput = form.querySelector(".prog-today-input") as HTMLInputElement;
    dayInput.value = "100";
    dayInput.dispatchEvent(new Event("input"));
    expect(form.textContent).toContain("FTM 400 → 500");

    // Toggle Edit plan figures
    expect(form.classList.contains("is-plan-editing")).toBe(false);
    (form.querySelector('button[data-action="toggle-plan-edit"]') as HTMLButtonElement).click();
    expect(form.classList.contains("is-plan-editing")).toBe(true);

    // SLB reload for 2026-12-07 derives baseFtm = 5 - 1 = 4 and shows feedback banner
    const siteInp = form.querySelector('input[name="site_name"]') as HTMLInputElement;
    siteInp.value = "SLB";
    siteInp.dispatchEvent(new Event("change"));
    expect(form.querySelector(".feedback-banner")?.textContent).toContain("Re-check EW qty with survey sheet");
    expect((form.querySelector('input[name="achieved_till_date_cr"]') as HTMLInputElement).value).toBe("12");

    // Cards display Queued 10:00 AM badge, feedback banner & Admin Approve button
    expect(root.querySelector('[data-progress-card="PR_PRIOR"] [data-approval-badge]')?.textContent).toContain("Approved by ED · Queued 10:00 AM");
    expect(root.querySelector('[data-progress-card="PR_YEST_REJ"] [data-review-feedback="true"]')?.textContent).toContain("Re-check EW qty with survey sheet");
    const prevConfirmApprove = window.confirm;
    window.confirm = () => true;
    try {
      (root.querySelector('[data-progress-card="PR_YEST_REJ"] button[data-action="review-approve"]') as HTMLButtonElement).click();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.confirm = prevConfirmApprove;
    }
    expect(reviewedCalls).toEqual([{ id: "PR_YEST_REJ", decision: "approved", fb: "" }]);
  });

  it("shows Delete on progress cards for admins anytime and blocks editors after CEO dispatch", async () => {
    const deleted: string[] = [];
    const dispatched = {
      report_id: "PR_SENT",
      site_name: "SAB",
      report_date: "2026-12-07",
      greeting: "",
      plan_month_cr: 30,
      plan_till_date_cr: 10,
      achieved_till_date_cr: 8,
      achieved_day_cr: 0.5,
      activities: [{ name: "EW", unit: "Cum Lacs", plan_ftm: 5, ach_ftm: 2, ach_day: 0.2 }],
      remarks: "",
      financial_pct: 27,
      whatsapp_text: "",
      card_url: "",
      entered_by: "sab.eng@variqo.in",
      entered_utc: "2026-12-08T04:00:00Z",
      approval_status: "approved" as const,
      dispatched_to_ceo_at: "2026-12-08T04:30:00Z",
    };
    const draft = { ...dispatched, report_id: "PR_DRAFT", dispatched_to_ceo_at: "", approval_status: "pending" as const };

    const editorSec = dailyProgressSection({ as_on: "2026-12-08", rows: [dispatched, draft] }, true, false, ["SAB"], {
      save: async (input) => ({ ...draft, ...input }),
      deleteProgress: async (id) => {
        deleted.push(id);
        return { status: "deleted", report_id: id };
      },
      reload: () => {},
    });
    root.replaceChildren(editorSec);
    expect(root.querySelector('[data-progress-card="PR_SENT"] button[data-action="delete-progress"]')).toBeNull();
    const draftDel = root.querySelector('[data-progress-card="PR_DRAFT"] button[data-action="delete-progress"]') as HTMLButtonElement;
    expect(draftDel).not.toBeNull();
    expect(root.textContent).toContain("Last saved by sab.eng");

    const prevConfirm = window.confirm;
    window.confirm = () => true;
    try {
      draftDel.click();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.confirm = prevConfirm;
    }
    expect(deleted).toEqual(["PR_DRAFT"]);
  });

  it("gates progress Approve button to Partner/ED and enables Send PDF to CEO only when approved", async () => {
    const sent: Array<{ id: string; aud: string }> = [];
    const baseRow = {
      report_id: "PR_PEND",
      site_name: "SAB",
      report_date: "2026-12-08",
      greeting: "",
      plan_month_cr: 30,
      plan_till_date_cr: 10,
      achieved_till_date_cr: 8,
      achieved_day_cr: 0.5,
      activities: [{ name: "EW", unit: "Cum Lacs", plan_ftm: 5, ach_ftm: 2, ach_day: 0.2 }],
      remarks: "",
      financial_pct: 27,
      whatsapp_text: "",
      card_url: "",
      entered_by: "sab.eng@variqo.in",
      entered_utc: "2026-12-09T04:00:00Z",
      approval_status: "pending" as const,
      reviewed_by: "",
      dispatched_to_ceo_at: "",
    };
    const appRow = { ...baseRow, report_id: "PR_APP", site_name: "SLB", approval_status: "approved" as const, reviewed_by: "Prasoon Sir" };

    const sec = dailyProgressSection({ as_on: "2026-12-09", rows: [baseRow, appRow] }, true, true, [], {
      save: async () => baseRow,
      reload: () => {},
      isFinalApprover: false,
      reviewProgress: async () => baseRow,
      sendWhatsapp: async (id, aud) => {
        sent.push({ id, aud });
        return { status: "dispatched", transport: "meta", report_id: id, audience: aud, results: [{ recipient_name: "CEO", target: "+9198", status: "sent", error_detail: "" }] };
      },
    });
    root.replaceChildren(sec);

    // Non-approver admin cannot see Approve/Hold/Reject buttons
    expect(root.querySelector('[data-progress-card="PR_PEND"] button[data-action="review-approve"]')).toBeNull();
    // Send disabled on pending card, enabled on approved card with Both / CEO only / GM only audience selector
    const pendSend = root.querySelector('[data-progress-card="PR_PEND"] button[data-action="send-progress-ceo"]') as HTMLButtonElement;
    const appSend = root.querySelector('[data-progress-card="PR_APP"] button[data-action="send-progress-ceo"]') as HTMLButtonElement;
    const audSel = root.querySelector('[data-progress-card="PR_APP"] select[data-progress-audience]') as HTMLSelectElement;
    expect(pendSend.disabled).toBe(true);
    expect(appSend.disabled).toBe(false);
    expect(appSend.textContent).toBe("Send PDF");
    expect(audSel.value).toBe("ceo");

    const prevConfirm = window.confirm;
    window.confirm = () => true;
    try {
      appSend.click();
      await new Promise((r) => setTimeout(r, 0));
      audSel.value = "gm_only";
      appSend.click();
      await new Promise((r) => setTimeout(r, 0));
    } finally {
      window.confirm = prevConfirm;
    }
    expect(sent).toEqual([{ id: "PR_APP", aud: "ceo" }, { id: "PR_APP", aud: "gm_only" }]);
  });

  it("renders inline progress form (no modal popup), parses DBK multi-line WhatsApp format, and hides/restores parameters from PDF & WhatsApp", async () => {
    const rawDbk = `DBK Patna Site Progress 08.12.2026

Plan FTM/Plan till date/Ach FTM/Ach FTD/%
68.74/17.7/8.37/1.13/12%

Plan FTM / Ach FTM / Ach FTD / Ach %

Earthwork (Cum):
32912/7971/1394/24%

Pond Ash (Cum):
34068/0/0/0%

RCC Drain (KM):
1.4/0.04/0/3%
*FTD Segment launching DPR is pending.`;

    const parsed = parseRawProgressText(rawDbk, "2026-12-09");
    expect(parsed.input.site_name).toBe("DBK Patna");
    expect(parsed.input.report_date).toBe("2026-12-08");
    expect(parsed.input.plan_month_cr).toBe(68.74);
    expect(parsed.input.plan_till_date_cr).toBe(17.7);
    expect(parsed.input.achieved_till_date_cr).toBe(8.37);
    expect(parsed.input.achieved_day_cr).toBe(1.13);
    expect(parsed.input.remarks).toBe("FTD Segment launching DPR is pending.");
    expect(parsed.parsedCount).toBe(3);

    const savedPayloads: Array<ReturnType<typeof parseRawProgressText>["input"]> = [];
    const sec = dailyProgressSection({ as_on: "2026-12-09", rows: [] }, true, true, ["DBK Patna"], {
      save: async (input) => {
        savedPayloads.push(input);
        return {
          ...input,
          report_id: "PR_DBK_08",
          financial_pct: calcPct(input.achieved_till_date_cr, input.plan_month_cr),
          whatsapp_text: formatProgressWhatsappText(input),
          card_url: "/api/issues/progress/card?id=PR_DBK_08",
          entered_by: "rohit@variqo.in",
          entered_utc: "2026-12-09T05:00:00Z",
        };
      },
      reload: () => {},
    });
    root.replaceChildren(sec);

    // Inline form: no .composer-sheet or .composer-backdrop popup
    expect(root.querySelector("[data-progress-inline]")).not.toBeNull();
    expect(root.querySelector(".composer-sheet")).toBeNull();
    expect(root.querySelector(".composer-backdrop")).toBeNull();

    // Defaults to all 11 standard parameters
    const form = root.querySelector('form[data-form="site-progress"]') as HTMLFormElement;
    expect(form.querySelectorAll("[data-prog-activity]").length).toBe(11);

    // Hide Pond Ash via the eye icon -> moves to hidden tray, excluded from WhatsApp & submitted as hidden: true
    const pondRow = [...form.querySelectorAll<HTMLElement>("[data-prog-activity]")].find((r) => r.textContent?.includes("Pond Ash"))!;
    expect(pondRow.hidden).toBe(false);
    (pondRow.querySelector('button[data-action="toggle-hide-activity"]') as HTMLButtonElement).click();
    expect(pondRow.hidden).toBe(true);
    const tray = form.querySelector('[data-hidden-tray="true"]') as HTMLElement;
    expect(tray.hidden).toBe(false);
    expect(tray.textContent).toContain("Pond Ash");

    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 0));
    expect(savedPayloads.length).toBe(1);
    const pondSaved = savedPayloads[0]!.activities.find((a) => a.name === "Pond Ash");
    expect(pondSaved?.hidden).toBe(true);

    const waText = formatProgressWhatsappText(savedPayloads[0]!);
    expect(waText).not.toContain("Pond Ash");
    expect(waText).toContain("Earthwork");

    // Restore via chip unhides it immediately
    (tray.querySelector('button[data-action="restore-hidden-activity"]') as HTMLButtonElement).click();
    expect(pondRow.hidden).toBe(false);
    expect(tray.hidden).toBe(true);

    // Add activity (11 -> 12) then delete it in 1 tap (12 -> 11)
    const addBtn = [...form.querySelectorAll("button")].find((b) => b.textContent === "Add activity") as HTMLButtonElement;
    addBtn.click();
    const afterAdd = form.querySelectorAll<HTMLElement>("[data-prog-activity]");
    expect(afterAdd.length).toBe(12);
    const addedRow = afterAdd[afterAdd.length - 1]!;
    (addedRow.querySelector('button[data-action="delete-activity"]') as HTMLButtonElement).click();
    expect(form.querySelectorAll("[data-prog-activity]").length).toBe(11);
  });
});
