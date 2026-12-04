// Pure TypeScript OpenXML (.xlsx) workbook exporter with zero external dependencies.

export type XlsxStyleId =
  | "plain" | "darkHdr"
  | "vTitle" | "vSub" | "vSecLabel" | "vHdr" | "vSec"
  | "vBody" | "vBodyC" | "vNum" | "vCh" | "vKm"
  | "vDone" | "vLand" | "vCos" | "vWarn" | "vYes"
  | "vTotal" | "vTotalLbl" | "vBold" | "vBoldNum"
  | "vDec2" | "vDec3" | "vPct" | "vDate" | "vBoldDec2" | "vBoldPct"
  | "vInDec2" | "vInPct" | "vInTxt" | "vInDate";

export interface XlsxCell {
  readonly v: string | number;
  readonly f?: string;
  readonly s?: XlsxStyleId;
}

export type XlsxRowInput = readonly (string | number | XlsxCell)[];

export interface XlsxSheet {
  readonly name: string;
  readonly rows?: readonly (readonly (string | number)[])[];
  readonly headerRows?: number;
  readonly styledRows?: readonly XlsxRowInput[];
  readonly colWidths?: readonly number[];
  readonly rowHeights?: Readonly<Record<number, number>>;
  readonly merges?: readonly string[];
  readonly autoFilterRef?: string;
  readonly freezeCell?: string;
  readonly hideGridLines?: boolean;
}

const STYLE_LIST: readonly XlsxStyleId[] = [
  "plain", "darkHdr", "vTitle", "vSub", "vSecLabel", "vHdr", "vSec", "vBody", "vBodyC", "vNum", "vCh", "vKm",
  "vDone", "vLand", "vCos", "vWarn", "vYes", "vTotal", "vTotalLbl", "vBold", "vBoldNum",
  "vDec2", "vDec3", "vPct", "vDate", "vBoldDec2", "vBoldPct", "vInDec2", "vInPct", "vInTxt", "vInDate",
];

function xmlEsc(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export const xc = (v: string | number, s?: XlsxStyleId): XlsxCell => (s ? { v, s } : { v });

export function variqoSheet(
  name: string,
  title: string,
  hdrs: readonly string[],
  body: readonly XlsxRowInput[],
  opts: Partial<XlsxSheet> = {},
): XlsxSheet {
  return {
    name,
    styledRows: [[], ["", xc(title, "vTitle")], [], ["", ...hdrs.map((h) => xc(h, "vHdr"))], ...body],
    hideGridLines: true,
    ...opts,
  };
}

export function colLetter(index: number): string {
  let out = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseCellCoords(ref: string): { col: number; row: number } {
  const m = /^([A-Z]+)(\d+)$/.exec(ref.trim().toUpperCase());
  if (!m || !m[1] || !m[2]) { return { col: 0, row: 1 }; }
  let col = 0;
  for (let i = 0; i < m[1].length; i += 1) {
    col = col * 26 + (m[1].charCodeAt(i) - 64);
  }
  return { col: col - 1, row: Number(m[2]) - 1 };
}

function buildSheetViewsXml(sh: XlsxSheet): string {
  const grid = sh.hideGridLines ? ' showGridLines="0"' : "";
  if (!sh.freezeCell) {
    return grid ? `<sheetViews><sheetView${grid} workbookViewId="0"/></sheetViews>` : "";
  }
  const { col, row } = parseCellCoords(sh.freezeCell);
  const xSplit = col > 0 ? ` xSplit="${col}"` : "";
  const ySplit = row > 0 ? ` ySplit="${row}"` : "";
  const activePane = col > 0 && row > 0 ? "bottomRight" : row > 0 ? "bottomLeft" : "topRight";
  return `<sheetViews><sheetView${grid} workbookViewId="0"><pane${xSplit}${ySplit} topLeftCell="${sh.freezeCell.toUpperCase()}" activePane="${activePane}" state="frozen"/></sheetView></sheetViews>`;
}

function buildColsXml(colWidths?: readonly number[]): string {
  if (!colWidths || colWidths.length === 0) { return ""; }
  const cols = colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("");
  return `<cols>${cols}</cols>`;
}

function buildMergesXml(merges?: readonly string[]): string {
  if (!merges || merges.length === 0) { return ""; }
  return `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>`;
}

function isXlsxCell(val: string | number | XlsxCell): val is XlsxCell {
  return typeof val === "object" && val !== null && "v" in val;
}

function renderFormulaCellXml(ref: string, val: string | number, formula: string, style: string): string {
  const isStr = typeof val === "string" && val !== "";
  const tAttr = isStr ? ' t="str"' : "";
  const cached = typeof val === "number" && Number.isFinite(val)
    ? `<v>${val}</v>`
    : (isStr ? `<v>${xmlEsc(val)}</v>` : "");
  return `<c r="${ref}"${tAttr}${style}><f>${xmlEsc(formula)}</f>${cached}</c>`;
}

function renderCellXml(ref: string, rawVal: string | number | XlsxCell, defaultStyleIdx: number): string {
  const val = isXlsxCell(rawVal) ? rawVal.v : rawVal;
  const formula = isXlsxCell(rawVal) ? rawVal.f : undefined;
  const sIdx = isXlsxCell(rawVal) && rawVal.s ? Math.max(0, STYLE_LIST.indexOf(rawVal.s)) : defaultStyleIdx;
  const style = sIdx > 0 ? ` s="${sIdx}"` : "";
  if (formula !== undefined && formula !== "") { return renderFormulaCellXml(ref, val, formula, style); }
  if (typeof val === "number" && Number.isFinite(val)) { return `<c r="${ref}"${style}><v>${val}</v></c>`; }
  if (val === "") { return sIdx === 0 ? "" : `<c r="${ref}"${style}/>`; }
  return `<c r="${ref}" t="inlineStr"${style}><is><t>${xmlEsc(val)}</t></is></c>`;
}

const XML_HDR = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const SS_NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const RELS_NS = 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"';
const OXML_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function buildSheetXml(sh: XlsxSheet): string {
  const rows: readonly XlsxRowInput[] = sh.styledRows ?? sh.rows ?? [];
  const headerRows = sh.styledRows ? 0 : (sh.headerRows ?? 1);
  const out = [
    XML_HDR,
    `<worksheet ${SS_NS}>`,
    buildSheetViewsXml(sh),
    buildColsXml(sh.colWidths),
    "<sheetData>",
  ];
  for (let r = 0; r < rows.length; r += 1) {
    const rowNum = r + 1;
    const customH = sh.rowHeights?.[rowNum];
    const htAttr = customH !== undefined ? ` ht="${customH}" customHeight="1"` : "";
    const defStyle = r < headerRows ? 1 : 0;
    out.push(`<row r="${rowNum}"${htAttr}>`);
    const row = rows[r] ?? [];
    for (let c = 0; c < row.length; c += 1) {
      const cell = row[c];
      if (cell === undefined) { continue; }
      const xml = renderCellXml(`${colLetter(c)}${rowNum}`, cell, defStyle);
      if (xml !== "") { out.push(xml); }
    }
    out.push("</row>");
  }
  const afXml = sh.autoFilterRef ? `<autoFilter ref="${sh.autoFilterRef}"/>` : "";
  out.push("</sheetData>", afXml, buildMergesXml(sh.merges), "</worksheet>");
  return out.join("");
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c = (CRC_TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u16(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff];
}

function u32(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

function makeZipBytes(entries: readonly { readonly name: string; readonly content: string }[]): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes = enc.encode(entry.content);
    const crc = crc32(dataBytes);
    const len = dataBytes.length;

    const localHdr = new Uint8Array([
      0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ...u32(crc), ...u32(len), ...u32(len), ...u16(nameBytes.length), 0, 0,
    ]);
    localParts.push(localHdr, nameBytes, dataBytes);

    const centralHdr = new Uint8Array([
      0x50, 0x4b, 0x01, 0x02, 20, 0, 20, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ...u32(crc), ...u32(len), ...u32(len), ...u16(nameBytes.length), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      ...u32(offset),
    ]);
    centralParts.push(centralHdr, nameBytes);
    offset += localHdr.length + nameBytes.length + len;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array([
    0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0,
    ...u16(entries.length), ...u16(entries.length), ...u32(centralSize), ...u32(offset), 0, 0,
  ]);
  const totalLen = localParts.reduce((s, p) => s + p.length, 0) + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

const THIN_BDR = '<left style="thin"><color rgb="FFD9D9D9"/></left><right style="thin"><color rgb="FFD9D9D9"/></right><top style="thin"><color rgb="FFD9D9D9"/></top><bottom style="thin"><color rgb="FFD9D9D9"/></bottom>';

function buildStylesXml(): string {
  const fXml = "0,10,,Calibri;1,10,FFFFFFFF,Calibri;1,12,FFFF5F04,Verdana;0,9,FF595959,Verdana;1,9,FF000000,Verdana;1,9,FFFFFFFF,Verdana;0,9,FF000000,Verdana;0,9,FF006100,Verdana;0,9,FF9C0006,Verdana;0,9,FF9C5700,Verdana"
    .split(";").map((r) => { const [b, sz, c, nm] = r.split(","); return `<font>${b === "1" ? "<b/>" : ""}<sz val="${sz}"/>${c ? `<color rgb="${c}"/>` : ""}<name val="${nm}"/></font>`; }).join("");
  const lXml = ["", "gray125", "FF0F172A", "FFFF5F04", "FFF2F2F2", "FFC6EFCE", "FFFFC7CE", "FFEDE9FE", "FFFFEB9C", "FF15803D", "FFFFF9DB"]
    .map((f) => `<fill>${f === "" ? '<patternFill patternType="none"/>' : f === "gray125" ? '<patternFill patternType="gray125"/>' : `<patternFill patternType="solid"><fgColor rgb="${f}"/></patternFill>`}</fill>`).join("");
  const xXml = (
    "0,0,0,0,,,0;0,1,2,0,,,0;0,2,0,0,,,0;0,3,0,0,,,0;0,4,0,0,,,0;0,5,3,1,c,c,1;0,4,4,1,,,0;0,6,0,1,,c,0;0,6,0,1,c,c,0;165,6,0,1,r,c,0;164,6,0,1,c,c,0;166,6,0,1,r,c,0;0,7,5,1,c,c,0;0,8,6,1,c,c,0;0,6,7,1,c,c,0;0,9,8,1,c,c,0;0,5,9,1,c,c,0;165,7,5,1,r,c,0;0,7,5,1,,c,0;0,4,4,1,,,0;165,4,4,1,r,c,0;"
    + "167,6,0,1,r,c,0;168,6,0,1,r,c,0;169,6,0,1,r,c,0;170,6,0,1,c,c,0;167,4,4,1,r,c,0;169,4,4,1,r,c,0;167,4,10,1,r,c,0;169,4,10,1,r,c,0;0,4,10,1,c,c,0;170,4,10,1,c,c,0"
  )
    .split(";").map((r) => {
      const [n, f, l, b, h, v, w] = r.split(",");
      const al = h || v || w === "1" ? `<alignment${h ? ` horizontal="${h === "c" ? "center" : "right"}"` : ""}${v ? ' vertical="center"' : ""}${w === "1" ? ' wrapText="1"' : ""}/>` : "";
      const ap = `${n !== "0" ? ' applyNumberFormat="1"' : ""}${f !== "0" ? ' applyFont="1"' : ""}${l !== "0" ? ' applyFill="1"' : ""}${b !== "0" ? ' applyBorder="1"' : ""}${al ? ' applyAlignment="1"' : ""}`;
      return `<xf numFmtId="${n}" fontId="${f}" fillId="${l}" borderId="${b}" xfId="0"${ap}>${al}</xf>`;
    }).join("");
  return `${XML_HDR}<styleSheet ${SS_NS}><numFmts count="7"><numFmt numFmtId="164" formatCode="0&quot;+&quot;000"/><numFmt numFmtId="165" formatCode="#,##0"/><numFmt numFmtId="166" formatCode="0.000"/><numFmt numFmtId="167" formatCode="##,##,##0.00"/><numFmt numFmtId="168" formatCode="##,##,##0.000"/><numFmt numFmtId="169" formatCode="0.00%"/><numFmt numFmtId="170" formatCode="dd.mm.yyyy"/></numFmts>` +
    `<fonts count="10">${fXml}</fonts><fills count="11">${lXml}</fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${THIN_BDR}<diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="31">${xXml}</cellXfs></styleSheet>`;
}
const STYLES_XML = buildStylesXml();

export function buildWorkbookZipBytes(sheets: readonly XlsxSheet[]): Uint8Array {
  const ct = "application/vnd.openxmlformats-officedocument";
  const contentTypes =
    `${XML_HDR}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Override PartName="/xl/workbook.xml" ContentType="${ct}.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="${ct}.spreadsheetml.styles+xml"/>` +
    sheets.map((_, idx) => `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="${ct}.spreadsheetml.worksheet+xml"/>`).join("") +
    "</Types>";

  const rootRels = `${XML_HDR}<Relationships ${RELS_NS}><Relationship Id="rId1" Type="${OXML_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const wbXml = `${XML_HDR}<workbook ${SS_NS} xmlns:r="${OXML_REL}"><sheets>${sheets.map((sh, idx) => `<sheet name="${xmlEsc(sh.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`).join("")}</sheets></workbook>`;
  const wbRels = `${XML_HDR}<Relationships ${RELS_NS}>${sheets.map((_, idx) => `<Relationship Id="rId${idx + 1}" Type="${OXML_REL}/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="${OXML_REL}/styles" Target="styles.xml"/></Relationships>`;

  const zipEntries: { name: string; content: string }[] = [
    { name: "[Content_Types].xml", content: contentTypes },
    { name: "_rels/.rels", content: rootRels },
    { name: "xl/workbook.xml", content: wbXml },
    { name: "xl/_rels/workbook.xml.rels", content: wbRels },
    { name: "xl/styles.xml", content: STYLES_XML },
  ];

  sheets.forEach((sh, idx) => {
    zipEntries.push({
      name: `xl/worksheets/sheet${idx + 1}.xml`,
      content: buildSheetXml(sh),
    });
  });

  return makeZipBytes(zipEntries);
}

export function exportWorkbookXlsx(filename: string, sheets: readonly XlsxSheet[]): void {
  const bytes = buildWorkbookZipBytes(sheets);
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
