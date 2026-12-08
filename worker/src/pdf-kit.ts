// Small A4 PDF 1.4 toolkit shared by the Site Issue Sheet and Daily Progress PDFs.
// Coordinates are measured from the TOP of the page (y grows downward) and converted here.
// Text uses the built-in Helvetica faces with their real AFM widths, so wrapping and right-alignment are exact.
import { sanitizePdfText, sanitizePdfUri } from "./pdf-card-draw";
import { VARIQO_LOGO_H, VARIQO_LOGO_W, variqoLogoJpgBytes } from "./variqo-logo-data";

export const PAGE_W = 595.28;
export const PAGE_H = 841.89;
export const M = 32;
export const CW = PAGE_W - M * 2;
export const BOTTOM = 786;

/** Variqo brand palette as PDF "r g b" strings. */
export const C = {
  white: "1 1 1",
  ink: "0.090 0.125 0.165",
  ink2: "0.212 0.259 0.314",
  muted: "0.365 0.412 0.463",
  line: "0.851 0.851 0.851",
  track: "0.925 0.937 0.949",
  soft: "0.965 0.969 0.976",
  orange: "0.945 0.353 0.133",
  orangeInk: "0.761 0.255 0.047",
  orangeSoft: "1 0.953 0.925",
  orangeLine: "0.988 0.816 0.737",
  coral: "1 0.220 0.361",
  coralInk: "0.659 0.075 0.243",
  coralSoft: "1 0.961 0.969",
  coralLine: "1 0.800 0.835",
  amber: "0.929 0.631 0",
  amberInk: "0.541 0.353 0",
  amberSoft: "1 0.984 0.922",
  amberLine: "0.992 0.902 0.541",
  green: "0.106 0.686 0.478",
  greenInk: "0.016 0.471 0.341",
  greenSoft: "0.941 0.992 0.957",
  greenLine: "0.733 0.969 0.816",
  blue: "0.145 0.416 0.749",
  blueInk: "0.118 0.251 0.686",
  blueSoft: "0.937 0.965 1",
  slate: "0.639 0.694 0.761",
} as const;

export type Font = "R" | "B";

/** One colour family: solid mark, dark text, pale fill, border. */
export interface Tone {
  readonly solid: string;
  readonly ink: string;
  readonly soft: string;
  readonly line: string;
}

export const TONES = {
  coral: { solid: C.coral, ink: C.coralInk, soft: C.coralSoft, line: C.coralLine },
  amber: { solid: C.amber, ink: C.amberInk, soft: C.amberSoft, line: C.amberLine },
  green: { solid: C.green, ink: C.greenInk, soft: C.greenSoft, line: C.greenLine },
  blue: { solid: C.blue, ink: C.blueInk, soft: C.blueSoft, line: "0.749 0.859 0.996" },
  slate: { solid: C.slate, ink: C.ink2, soft: C.soft, line: C.line },
  orange: { solid: C.orange, ink: C.orangeInk, soft: C.orangeSoft, line: C.orangeLine },
} as const satisfies Record<string, Tone>;

// Helvetica and Helvetica-Bold advance widths (1/1000 em) for ASCII 32..126, from the Adobe AFM files.
const W_REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];

/** Plain printable ASCII, the same characters the page will actually show. */
export function plain(raw: string): string {
  return sanitizePdfText(raw).replaceAll("\\(", "(").replaceAll("\\)", ")").replaceAll("\\\\", "\\");
}

export function textWidth(txt: string, font: Font, size: number): number {
  const table = font === "B" ? W_BOLD : W_REG;
  let units = 0;
  for (const ch of plain(txt)) units += table[ch.charCodeAt(0) - 32] ?? 556;
  return (units * size) / 1000;
}

/** Word-wrap to a width in points; very long words are broken. Never returns an empty list. */
export function wrap(raw: string, font: Font, size: number, maxW: number): string[] {
  const words = plain(raw).split(" ").filter((w) => w !== "");
  if (words.length === 0) return ["-"];
  const lines: string[] = [];
  let cur = "";
  for (const word of words) {
    const cand = cur === "" ? word : `${cur} ${word}`;
    if (textWidth(cand, font, size) <= maxW) {
      cur = cand;
      continue;
    }
    if (cur !== "") lines.push(cur);
    cur = word;
    while (textWidth(cur, font, size) > maxW && cur.length > 1) {
      let cut = cur.length - 1;
      while (cut > 1 && textWidth(cur.slice(0, cut), font, size) > maxW) cut -= 1;
      lines.push(cur.slice(0, cut));
      cur = cur.slice(cut);
    }
  }
  if (cur !== "") lines.push(cur);
  return lines;
}

/** Trim to fit one line, adding "..." when cut. */
export function fit(raw: string, font: Font, size: number, maxW: number): string {
  const s = plain(raw);
  if (textWidth(s, font, size) <= maxW) return s;
  let cut = s.length;
  while (cut > 1 && textWidth(`${s.slice(0, cut)}...`, font, size) > maxW) cut -= 1;
  return `${s.slice(0, cut).trimEnd()}...`;
}

export interface Link {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly uri: string;
}

export class Page {
  readonly ops: string[] = [];
  readonly links: Link[] = [];

  rect(x: number, top: number, w: number, h: number, fill: string): void {
    this.ops.push(`${fill} rg ${n(x)} ${n(PAGE_H - top - h)} ${n(w)} ${n(h)} re f`);
  }

  line(x1: number, top1: number, x2: number, top2: number, rgb: string, width = 0.75): void {
    this.ops.push(`${rgb} RG ${n(width)} w 0 J ${n(x1)} ${n(PAGE_H - top1)} m ${n(x2)} ${n(PAGE_H - top2)} l S`);
  }

  /** Rounded rectangle; pass fill and/or stroke colours. */
  round(x: number, top: number, w: number, h: number, r: number, style: { readonly fill?: string; readonly stroke?: string; readonly width?: number }): void {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    const k = rr * 0.5523;
    const x2 = x + w;
    const yTop = PAGE_H - top;
    const yBot = yTop - h;
    const path = [
      `${n(x + rr)} ${n(yBot)} m`,
      `${n(x2 - rr)} ${n(yBot)} l`,
      `${n(x2 - rr + k)} ${n(yBot)} ${n(x2)} ${n(yBot + rr - k)} ${n(x2)} ${n(yBot + rr)} c`,
      `${n(x2)} ${n(yTop - rr)} l`,
      `${n(x2)} ${n(yTop - rr + k)} ${n(x2 - rr + k)} ${n(yTop)} ${n(x2 - rr)} ${n(yTop)} c`,
      `${n(x + rr)} ${n(yTop)} l`,
      `${n(x + rr - k)} ${n(yTop)} ${n(x)} ${n(yTop - rr + k)} ${n(x)} ${n(yTop - rr)} c`,
      `${n(x)} ${n(yBot + rr)} l`,
      `${n(x)} ${n(yBot + rr - k)} ${n(x + rr - k)} ${n(yBot)} ${n(x + rr)} ${n(yBot)} c h`,
    ].join(" ");
    const paint = style.fill !== undefined && style.stroke !== undefined ? "B" : style.fill !== undefined ? "f" : "S";
    const fill = style.fill !== undefined ? `${style.fill} rg ` : "";
    const stroke = style.stroke !== undefined ? `${style.stroke} RG ${n(style.width ?? 0.75)} w ` : "";
    this.ops.push(`${fill}${stroke}${path} ${paint}`);
  }

  /** Stroked arc, degrees clockwise from 12 o'clock, with round caps. */
  arc(cx: number, cyTop: number, r: number, fromDeg: number, toDeg: number, rgb: string, width: number): void {
    if (toDeg - fromDeg <= 0.01) return;
    const cy = PAGE_H - cyTop;
    const toPhi = (deg: number): number => ((90 - deg) * Math.PI) / 180;
    const parts: string[] = [];
    const steps = Math.ceil((toDeg - fromDeg) / 90);
    const span = (toDeg - fromDeg) / steps;
    for (let i = 0; i < steps; i += 1) {
      const p0 = toPhi(fromDeg + i * span);
      const p1 = toPhi(fromDeg + (i + 1) * span);
      const k = (4 / 3) * Math.tan((p1 - p0) / 4);
      const [x0, y0] = [cx + r * Math.cos(p0), cy + r * Math.sin(p0)];
      const [x3, y3] = [cx + r * Math.cos(p1), cy + r * Math.sin(p1)];
      const [x1, y1] = [x0 - k * r * Math.sin(p0), y0 + k * r * Math.cos(p0)];
      const [x2, y2] = [x3 + k * r * Math.sin(p1), y3 - k * r * Math.cos(p1)];
      if (i === 0) parts.push(`${n(x0)} ${n(y0)} m`);
      parts.push(`${n(x1)} ${n(y1)} ${n(x2)} ${n(y2)} ${n(x3)} ${n(y3)} c`);
    }
    this.ops.push(`${rgb} RG ${n(width)} w 1 J ${parts.join(" ")} S 0 J`);
  }

  text(font: Font, size: number, x: number, baseline: number, rgb: string, raw: string, align: "left" | "right" | "center" = "left"): number {
    const w = textWidth(raw, font, size);
    const left = align === "right" ? x - w : align === "center" ? x - w / 2 : x;
    this.ops.push(`BT /${font === "B" ? "F2" : "F1"} ${n(size)} Tf ${rgb} rg ${n(left)} ${n(PAGE_H - baseline)} Td (${sanitizePdfText(raw)}) Tj ET`);
    return w;
  }

  /** Draws pre-wrapped lines and returns the baseline after the last one. */
  lines(font: Font, size: number, x: number, firstBaseline: number, lh: number, rgb: string, lines: readonly string[]): number {
    let y = firstBaseline;
    for (const ln of lines) {
      this.text(font, size, x, y, rgb, ln);
      y += lh;
    }
    return y - lh;
  }

  /** Small rounded label: tinted fill, dark text. Returns its width. */
  pill(x: number, top: number, label: string, tone: Tone, opts: { readonly size?: number; readonly solid?: boolean } = {}): number {
    const size = opts.size ?? 8;
    const w = textWidth(label, "B", size) + 14;
    const h = size + 8;
    this.round(x, top, w, h, h / 2, opts.solid === true ? { fill: tone.solid } : { fill: tone.soft, stroke: tone.line, width: 0.6 });
    this.text("B", size, x + 7, top + h / 2 + size * 0.35, opts.solid === true ? C.white : tone.ink, label);
    return w;
  }

  logo(x: number, top: number, h: number): number {
    const w = (VARIQO_LOGO_W / VARIQO_LOGO_H) * h;
    this.ops.push(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(PAGE_H - top - h)} cm /Im1 Do Q`);
    return w;
  }

  link(x: number, top: number, w: number, h: number, uri: string): void {
    this.links.push({ x1: x, y1: PAGE_H - top - h, x2: x + w, y2: PAGE_H - top, uri });
  }
}

function n(v: number): string {
  return v.toFixed(2);
}

/** Serialises pages with Helvetica (F1), Helvetica-Bold (F2), the Variqo logo (Im1) and link annotations. */
export function assemblePdf(pages: readonly Page[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0];
  let pos = 0;
  let nextId = 6;
  const raw = (b: Uint8Array): void => {
    parts.push(b);
    pos += b.length;
  };
  const str = (s: string): void => raw(enc.encode(s));
  const obj = (id: number, body: string): void => {
    offsets[id] = pos;
    str(`${id} 0 obj\n${body}\nendobj\n`);
  };
  const meta = pages.map((p) => ({ page: p, streamId: nextId++, pageId: nextId++, annotIds: p.links.map(() => nextId++) }));
  const logo = variqoLogoJpgBytes();
  str("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Kids [${meta.map((m) => `${m.pageId} 0 R`).join(" ")}] /Count ${meta.length} >>`);
  obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  obj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  offsets[5] = pos;
  str(`5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${VARIQO_LOGO_W} /Height ${VARIQO_LOGO_H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.length} >>\nstream\n`);
  raw(logo);
  str("\nendstream\nendobj\n");
  for (const m of meta) {
    const stream = m.page.ops.join("\n");
    obj(m.streamId, `<< /Length ${enc.encode(stream).length} >>\nstream\n${stream}\nendstream`);
    const annots = m.annotIds.length > 0 ? ` /Annots [${m.annotIds.map((id) => `${id} 0 R`).join(" ")}]` : "";
    obj(m.pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 5 0 R >> >> /Contents ${m.streamId} 0 R${annots} >>`);
    m.page.links.forEach((l, i) => {
      const rect = `[${n(l.x1)} ${n(l.y1)} ${n(l.x2)} ${n(l.y2)}]`;
      obj(m.annotIds[i] ?? 0, `<< /Type /Annot /Subtype /Link /Rect ${rect} /Border [0 0 0] /A << /S /URI /URI (${sanitizePdfUri(l.uri)}) >> >>`);
    });
  }
  const xref = pos;
  str(`xref\n0 ${nextId}\n0000000000 65535 f \n`);
  for (let id = 1; id < nextId; id += 1) str(`${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`);
  str(`trailer\n<< /Size ${nextId} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(pos);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** "Tuesday, 8 December 2026" from an ISO date; the input unchanged if it is not one. */
export function longDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (m === null) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${DAYS[d.getUTCDay()]}, ${Number(m[3])} ${MONTHS[d.getUTCMonth()]} ${m[1]}`;
}

export function monthName(iso: string): string {
  const m = /^\d{4}-(\d{2})-\d{2}$/.exec(iso.trim());
  return m === null ? "this month" : (MONTHS[Number(m[1]) - 1] ?? "this month");
}

/** Shared page furniture: header strip on every page, footer with page numbers. */
export function drawRunningHeader(p: Page, title: string, scope: string, dateText: string): number {
  p.logo(M, 26, 22);
  p.text("B", 10, M + 70, 41, C.ink, fit(`${title}  |  ${scope}`, "B", 10, CW - 200));
  p.text("R", 9, M + CW, 41, C.muted, dateText, "right");
  p.line(M, 58, M + CW, 58, C.line, 0.75);
  return 76;
}

export function drawFooters(pages: readonly Page[], label: string): void {
  pages.forEach((p, i) => {
    p.line(M, 806, M + CW, 806, C.line, 0.6);
    p.text("B", 8, M, 820, C.orange, "Variqo Consulting LLP");
    p.text("R", 8, M + textWidth("Variqo Consulting LLP", "B", 8) + 8, 820, C.muted, fit(label, "R", 8, CW - 220));
    p.text("R", 8, M + CW, 820, C.muted, `Page ${i + 1} of ${pages.length}`, "right");
  });
}
