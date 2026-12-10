// @vitest-environment happy-dom
// Verifies official Variqo logo rendering in login screen and browser PDF export.
import { beforeEach, describe, expect, it } from "vitest";
import { loginCard } from "../src/auth-views";
import { buildVariqoIssuesPdfBytes } from "../src/pdf-export";

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("Variqo logo integration (web)", () => {
  it("renders official Variqo PNG logo inside the login card without altering heading", () => {
    const card = loginCard({ microsoft_enabled: false, passcode_enabled: true, access_enabled: false }, null, async () => {});
    const img = card.querySelector("img.brand-logo") as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img?.getAttribute("src")).toBe("./icons/variqo-logo.png");
    expect(img?.getAttribute("alt")).toBe("Variqo");
    expect(card.querySelector("h1")?.textContent).toBe("Variqo Site Escalation Tracker");
  });

  it("embeds Variqo JPEG XObject /Im1 inside browser-exported PDF", () => {
    const pdf = buildVariqoIssuesPdfBytes({
      title: "Variqo Escalations",
      scopeLabel: "SLB",
      asOn: "2026-12-07",
      showCeoCol: true,
      rows: [
        {
          entry_id: "E-1",
          issue_key: "ISS-1",
          site_name: "SLB",
          issue: "Pier P42 reinforcement approval pending",
          timeline: "2026-12-10",
          responsibility: "Rajesh Sharma",
          opened_on: "2026-12-01",
          criticality: "High",
          impact: "Concreting held up",
          current_status: "Awaiting design sign-off",
          action_required: "",
          ceo_name: "Mr. Verma",
          gm_planning: "Mr. Rakesh More",
          resolved: 0,
          supersedes: null,
          entered_by: "site@variqo.in",
          entered_utc: "2026-12-07T06:00:00Z",
          photo_key: "",
          client_hold: 0,
          attachment_name: "",
          attachment_mime: "",
          aging_days: 6,
        },
      ],
    });
    const ascii = new TextDecoder("latin1").decode(pdf);
    expect(ascii.startsWith("%PDF-1.4")).toBe(true);
    expect(ascii).toContain("/Subtype /Image");
    expect(ascii).toContain("/Filter /DCTDecode");
    expect(ascii).toContain("/Im1 Do");
    expect(ascii.trimEnd().endsWith("%%EOF")).toBe(true);
  });
});
