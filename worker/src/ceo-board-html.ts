// Mobile-first HTML/CSS/JS renderer for the 1-Tap Passwordless CEO Live Escalation Board.
import type { SiteIssueRow } from "./site-issues";

export interface CeoBoardViewData {
  readonly recipientName: string;
  readonly scopeLabel: string;
  readonly asOn: string;
  readonly pdfHref: string;
  readonly openRows: readonly SiteIssueRow[];
  readonly closedRows: readonly SiteIssueRow[];
  readonly attachmentUrls: ReadonlyMap<string, string>;
}

const CRIT_RANK: Readonly<Record<string, number>> = { High: 0, Medium: 1, Low: 2, "": 3 };

function escHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isFresh24h(row: SiteIssueRow, asOn: string): boolean {
  if (row.opened_on === asOn) return true;
  const dayMs = Date.parse(`${asOn}T23:59:59Z`);
  const entMs = Date.parse(row.entered_utc);
  return Number.isFinite(dayMs) && Number.isFinite(entMs) && dayMs - entMs <= 36 * 3600 * 1000;
}

function cardVariant(row: SiteIssueRow): { readonly cls: string; readonly pillCls: string; readonly label: string } {
  if (row.resolved === 1) return { cls: "card is-closed", pillCls: "pill pill-green", label: "CLOSED / RESOLVED" };
  if (row.criticality === "High") return { cls: "card is-high", pillCls: "pill pill-red", label: "HIGH PRIORITY" };
  if (row.criticality === "Medium") return { cls: "card is-med", pillCls: "pill pill-amber", label: "MEDIUM PRIORITY" };
  return { cls: "card is-low", pillCls: "pill pill-slate", label: row.criticality === "Low" ? "LOW PRIORITY" : "OPEN" };
}

function renderAttachmentBlock(row: SiteIssueRow, fileUrl: string): string {
  if (row.photo_key === "" || fileUrl === "") return "";
  const safeUrl = escHtml(fileUrl);
  const label = escHtml(row.attachment_name || "View Site Attachment");
  const imgTag = row.attachment_mime.startsWith("image/")
    ? `<a href="${safeUrl}" target="_blank" rel="noopener"><img class="att-thumb" src="${safeUrl}" alt="${label}" loading="lazy"/></a>`
    : "";
  return `<div class="att-box">${imgTag}<a class="att-btn" href="${safeUrl}" target="_blank" rel="noopener">&#128206; ${label} &#8599;</a></div>`;
}

function renderActionControls(row: SiteIssueRow): string {
  if (row.resolved === 1) return "";
  const id = escHtml(row.entry_id);
  const site = escHtml(row.site_name);
  const issue = escHtml(row.issue);
  return [
    `<div class="act-bar" data-entry="${id}" data-site="${site}" data-issue="${issue}">`,
    `<button type="button" class="act-btn act-call" data-act="call_me">&#128222; Call Me</button>`,
    `<button type="button" class="act-btn act-ok" data-act="noted">&#9989; Noted</button>`,
    `<button type="button" class="act-btn act-note" data-act="toggle_note">&#128172; Quick Note</button>`,
    `</div>`,
    `<div class="note-row" hidden><input type="text" maxlength="280" placeholder="Type 1-line instruction for Variqo team..."/><button type="button" class="act-btn act-send" data-act="send_note">Send</button></div>`,
    `<div class="act-feedback" hidden></div>`,
  ].join("");
}

function renderSingleCard(row: SiteIssueRow, asOn: string, fileUrl: string): string {
  const v = cardVariant(row);
  const aged = row.resolved === 0 && row.aging_days >= 14 ? "1" : "0";
  const freshTag = row.resolved === 0 && isFresh24h(row, asOn) ? `<span class="pill pill-new">NEW</span>` : "";
  const ageTxt = row.resolved === 1 ? "Closed" : `${row.aging_days}d open`;
  const impactHtml = row.impact.trim() !== "" ? `<div class="kv"><b>Impact:</b> ${escHtml(row.impact)}</div>` : "";
  const statusStr = row.current_status.trim() || (row.resolved === 1 ? "Resolved and closed" : "Pending update");
  const targetStr = row.timeline ? ` &bull; <b>Target:</b> ${escHtml(row.timeline)}` : "";
  return [
    `<article class="${v.cls}" data-kind="${row.resolved === 1 ? "closed" : "open"}" data-crit="${escHtml(row.criticality)}" data-aged="${aged}">`,
    `<div class="card-top"><span class="site">${escHtml(row.site_name)}</span><div class="pills">${freshTag}<span class="${v.pillCls}">${v.label}</span><span class="age">${ageTxt}</span></div></div>`,
    `<h2 class="issue-txt">${escHtml(row.issue)}</h2>`,
    impactHtml,
    `<div class="kv"><b>Status:</b> ${escHtml(statusStr)}</div>`,
    `<div class="meta"><b>Owner:</b> ${escHtml(row.responsibility || "-")} &bull; <b>Opened:</b> ${escHtml(row.opened_on)}${targetStr}</div>`,
    renderAttachmentBlock(row, fileUrl),
    renderActionControls(row),
    `</article>`,
  ].join("");
}

const BOARD_CSS = `
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f1f5f9;color:#0f172a;-webkit-font-smoothing:antialiased}
.hdr{background:#ff5f04;color:#fff;padding:18px 16px;position:sticky;top:0;z-index:20;box-shadow:0 2px 10px rgba(0,0,0,.12)}
.hdr-row{max-width:740px;margin:0 auto;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}
.brand{font-size:12px;font-weight:700;letter-spacing:.06em;opacity:.92}.title{font-size:19px;font-weight:800;margin-top:2px}.sub{font-size:13px;opacity:.94}
.pdf-btn{background:#fff;color:#c2410c;text-decoration:none;font-weight:700;font-size:13px;padding:9px 14px;border-radius:10px;white-space:nowrap}
.wrap{max-width:740px;margin:0 auto;padding:14px 12px 44px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:14px}
.kpi{background:#fff;border:2px solid #cbd5e1;border-radius:12px;padding:10px 8px;text-align:left;cursor:pointer}
.kpi.is-on{box-shadow:0 0 0 3px rgba(255,95,4,.35)}.kpi b{display:block;font-size:22px;line-height:1.1}.kpi span{font-size:11px;font-weight:700;color:#475569}
.k-high{background:#fef2f2;border-color:#fca5a5}.k-high b,.k-high span{color:#b91c1c}
.k-aged{background:#fffbeb;border-color:#fcd34d}.k-aged b,.k-aged span{color:#b45309}
.k-closed{background:#f0fdf4;border-color:#86efac}.k-closed b,.k-closed span{color:#15803d}
.sec{font-size:12px;font-weight:800;letter-spacing:.04em;color:#475569;margin:16px 2px 8px;text-transform:uppercase}.sec-green{color:#15803d}
.card{background:#fff;border:1px solid #cbd5e1;border-left:6px solid #475569;border-radius:14px;padding:14px;margin-bottom:12px;box-shadow:0 1px 4px rgba(15,23,42,.06)}
.card.is-high{border-color:#fca5a5;border-left-color:#dc2626}.card.is-med{border-color:#fcd34d;border-left-color:#d97706}
.card.is-closed{background:#f0fdf4;border-color:#86efac;border-left-color:#15803d}
.card-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px}
.site{font-size:15px;font-weight:800;color:#0f172a}.pills{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.pill{font-size:11px;font-weight:800;padding:4px 9px;border-radius:999px;color:#fff}
.pill-red{background:#dc2626}.pill-amber{background:#d97706}.pill-green{background:#15803d}.pill-slate{background:#475569}.pill-new{background:#2563eb}
.age{font-size:12px;font-weight:700;color:#475569}.issue-txt{margin:0 0 8px;font-size:16px;line-height:1.35;color:#111827}
.kv{font-size:14px;line-height:1.4;margin-bottom:5px;color:#334155}.meta{font-size:12.5px;color:#64748b;margin-top:6px}
.att-box{margin-top:10px;display:flex;flex-direction:column;gap:8px}.att-thumb{max-width:100%;max-height:220px;border-radius:10px;border:1px solid #e2e8f0;object-fit:cover}
.att-btn{display:inline-block;align-self:flex-start;background:#fff7ed;border:1px solid #fdba74;color:#c2410c;padding:7px 12px;border-radius:8px;font-size:13px;font-weight:700;text-decoration:none}
.act-bar{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}.act-btn{min-height:40px;padding:8px 12px;border-radius:10px;border:1px solid #cbd5e1;background:#f8fafc;font-size:13px;font-weight:700;cursor:pointer;color:#0f172a}
.act-call{background:#fef2f2;border-color:#fca5a5;color:#b91c1c}.act-ok{background:#f0fdf4;border-color:#86efac;color:#15803d}
.note-row{display:flex;gap:6px;margin-top:8px}.note-row input{flex:1;min-height:40px;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px}
.act-send{background:#ff5f04;border-color:#ff5f04;color:#fff}.act-feedback{margin-top:8px;font-size:13px;font-weight:700;color:#15803d}
.empty{background:#dcfce7;border:2px solid #4ade80;border-radius:14px;padding:20px;text-align:center;color:#14532d;font-weight:700}
@media(max-width:520px){.kpis{grid-template-columns:repeat(2,1fr)}}
`;

const BOARD_JS = `
document.querySelectorAll('.kpi').forEach(btn=>{
  btn.addEventListener('click',()=>{
    document.querySelectorAll('.kpi').forEach(b=>b.classList.remove('is-on'));
    btn.classList.add('is-on');
    const f=btn.dataset.filter;
    document.querySelectorAll('article.card').forEach(c=>{
      const show=(f==='all'&&c.dataset.kind==='open')||(f==='high'&&c.dataset.crit==='High'&&c.dataset.kind==='open')||(f==='aged'&&c.dataset.aged==='1')||(f==='closed'&&c.dataset.kind==='closed');
      c.hidden=!show;
    });
  });
});
async function sendAct(card,payload){
  const fb=card.querySelector('.act-feedback');
  fb.hidden=false;fb.style.color='#c2410c';fb.textContent='Sending...';
  const url=window.location.pathname.replace(/\\/brief$/,'/action')+window.location.search;
  const r=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
  const j=await r.json().catch(()=>({}));
  if(r.ok){fb.style.color='#15803d';fb.textContent='\\u2713 '+(j.message||'Sent to Variqo Leadership');}
  else{fb.style.color='#b91c1c';fb.textContent=j.detail||'Could not send right now';}
}
document.querySelectorAll('.act-bar button').forEach(b=>{
  b.addEventListener('click',()=>{
    const bar=b.closest('.act-bar'),card=b.closest('article.card'),act=b.dataset.act;
    if(act==='toggle_note'){const nr=card.querySelector('.note-row');nr.hidden=!nr.hidden;return;}
    sendAct(card,{action:act,entry_id:bar.dataset.entry,site_name:bar.dataset.site,issue:bar.dataset.issue});
  });
});
document.querySelectorAll('.act-send').forEach(b=>{
  b.addEventListener('click',()=>{
    const card=b.closest('article.card'),bar=card.querySelector('.act-bar'),inp=card.querySelector('.note-row input');
    if(!inp.value.trim())return;
    sendAct(card,{action:'note',entry_id:bar.dataset.entry,site_name:bar.dataset.site,issue:bar.dataset.issue,note:inp.value.trim()});
  });
});
`;

export function renderCeoBoardHtml(data: CeoBoardViewData): string {
  const openSorted = [...data.openRows].sort((a, b) => {
    const ra = CRIT_RANK[a.criticality] ?? 3;
    const rb = CRIT_RANK[b.criticality] ?? 3;
    return ra !== rb ? ra - rb : b.aging_days - a.aging_days;
  });
  const highCount = openSorted.filter((r) => r.criticality === "High").length;
  const agedCount = openSorted.filter((r) => r.aging_days >= 14).length;
  const openCards = openSorted.map((r) => renderSingleCard(r, data.asOn, data.attachmentUrls.get(r.photo_key) ?? "")).join("");
  const closedCards = data.closedRows.map((r) => renderSingleCard(r, data.asOn, data.attachmentUrls.get(r.photo_key) ?? "")).join("");
  const openSection = openSorted.length > 0
    ? `<div class="sec">Active Escalations (${openSorted.length})</div>${openCards}`
    : `<div class="empty">All assigned sites clear today &mdash; 0 active escalations.</div>`;
  const closedSection = data.closedRows.length > 0
    ? `<div class="sec sec-green">Closed Recently &mdash; Completed (${data.closedRows.length})</div>${closedCards}`
    : "";

  return [
    `<!doctype html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>`,
    `<title>Variqo Brief — ${escHtml(data.recipientName)}</title><style>${BOARD_CSS}</style></head><body>`,
    `<header class="hdr"><div class="hdr-row"><div><div class="brand">VARIQO CONSULTING LLP</div><div class="title">${escHtml(data.recipientName)}</div><div class="sub">${escHtml(data.scopeLabel)} &bull; ${escHtml(data.asOn)}</div></div><a class="pdf-btn" href="${escHtml(data.pdfHref)}" target="_blank" rel="noopener">Download PDF</a></div></header>`,
    `<main class="wrap"><div class="kpis">`,
    `<button type="button" class="kpi is-on" data-filter="all"><b>${openSorted.length}</b><span>ACTIVE</span></button>`,
    `<button type="button" class="kpi k-high" data-filter="high"><b>${highCount}</b><span>HIGH</span></button>`,
    `<button type="button" class="kpi k-aged" data-filter="aged"><b>${agedCount}</b><span>14D+ AGED</span></button>`,
    `<button type="button" class="kpi k-closed" data-filter="closed"><b>${data.closedRows.length}</b><span>CLOSED</span></button>`,
    `</div>${openSection}${closedSection}</main><script>${BOARD_JS}</script></body></html>`,
  ].join("");
}
