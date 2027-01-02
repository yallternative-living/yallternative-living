/**
 * @fileoverview Shared dual Light + Dark stationery email shell for all HTML
 * emails sent by the Y'allternative Living Cloudflare Worker.
 *
 * Design principles:
 *   - Light inline baseline matches :root[data-theme="light"] (warm paper
 *     #faf5ea on #f1e9d8, #221a14 ink, #5b4d3d muted, #7f4a13 accent) so email
 *     clients without media-query support (including Gmail mobile auto-dark)
 *     always stay crisp and high-contrast.
 *   - Clients honoring @media (prefers-color-scheme:dark) or Outlook's
 *     [data-ogsc]/[data-ogsb] switch to the site's dark palette (#0f0c0a
 *     canvas, #17130f sheet, #f3ead9 ink, #cfc0a8 muted, #d69b5c whiskey).
 *   - Quiet Georgia serif stationery: explicit 36x36 logo dimensions (prevents
 *     Outlook 512px stretch), no top accent color bars, no left-border callout
 *     stripes, no pure #fff/#000 glare.
 *   - Marketing footers inject into EMAIL_FOOTER_SLOT inside the sheet's footer
 *     cell rather than appending dangling markup after </html>.
 */

import { escapeHtml } from "./http.js";

export const CANONICAL_HELLO_EMAIL = "hello@yallternativeliving.com";
export const CANONICAL_ORDERS_EMAIL = "orders@yallternativeliving.com";
export const CANONICAL_SHOP_EMAIL = "shop@yallternativeliving.com";
export const CANONICAL_SAFETY_EMAIL = "safety@yallternativeliving.com";

export const EMAIL_FOOTER_SLOT = "<!--YL_EMAIL_FOOTER-->";

const DEFAULT_FOOTER_HTML =
  '<a class="yl-link" href="https://yallternativeliving.com" style="color:#7f4a13;text-decoration:underline;">yallternativeliving.com</a>';

const DARK_THEME_RULES = [
  [".yl-canvas", "background-color:#0f0c0a !important;", 1],
  [
    ".yl-sheet",
    "background-color:#17130f !important;border-color:#342a21 !important;color:#f3ead9 !important;",
    1
  ],
  [".yl-sheet h2", "color:#f3ead9 !important;"],
  [".yl-rule", "border-color:#2c231b !important;"],
  [".yl-brand", "color:#f3ead9 !important;"],
  [".yl-heading", "color:#f3ead9 !important;"],
  [".yl-subheading", "color:#d69b5c !important;"],
  [".yl-body", "color:#e8dfd0 !important;"],
  [".yl-muted", "color:#cfc0a8 !important;"],
  [".yl-accent", "color:#d69b5c !important;"],
  [".yl-link", "color:#d69b5c !important;"],
  [".yl-alert", "color:#f09a82 !important;"],
  [
    ".yl-well",
    "background-color:#221b15 !important;border-color:#342a21 !important;color:#f3ead9 !important;",
    1
  ],
  [".yl-btn", "background-color:#d69b5c !important;color:#17130f !important;", 1]
];

const THEME_STYLES =
  "<style>" +
  ":root{color-scheme:light dark;supported-color-schemes:light dark;}" +
  ".yl-sheet h2{margin:0 0 16px;font-family:Georgia,'Times New Roman',serif;font-size:21px;line-height:1.3;font-weight:400;color:#221a14;}" +
  "@media (prefers-color-scheme:dark){" +
  DARK_THEME_RULES.map(([sel, decl]) => `${sel}{${decl}}`).join("") +
  "}" +
  DARK_THEME_RULES.map(
    ([sel, decl, bg]) => `${bg ? `[data-ogsb] ${sel},` : ""}[data-ogsc] ${sel}{${decl}}`
  ).join("") +
  "</style>";

/**
 * Wraps email body HTML in the Y'allternative Living Light + Dark stationery.
 *
 * @param {object} opts
 * @param {string} [opts.preheader]  hidden inbox preview line (escaped automatically)
 * @param {string} [opts.heading]    main serif H1 (escaped automatically; omit to render own heading)
 * @param {string} opts.bodyHtml     trusted/escaped HTML for the email body
 * @param {string} [opts.footerHtml] trusted/escaped HTML for the footer cell
 * @param {string} [opts.lang]       BCP-47 document language tag (defaults to "en")
 */
export function renderEmailShell({
  preheader = "",
  heading = "",
  bodyHtml = "",
  footerHtml,
  lang = "en"
} = {}) {
  const safeLang =
    typeof lang === "string" && /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(lang.trim())
      ? lang.trim()
      : "en";
  const safePreheader = preheader
    ? `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#f1e9d8;">${escapeHtml(preheader)}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;</div>`
    : "";
  const headingHtml = heading
    ? `<h1 class="yl-heading" style="margin:0 0 18px;font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:24px;line-height:1.28;font-weight:400;color:#221a14;">${escapeHtml(heading)}</h1>`
    : "";
  const resolvedFooter =
    footerHtml !== undefined && footerHtml !== null ? footerHtml : DEFAULT_FOOTER_HTML;

  return (
    `<!DOCTYPE html><html lang="${escapeHtml(safeLang)}"><head><meta charset="UTF-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1.0">' +
    '<meta name="color-scheme" content="light dark">' +
    '<meta name="supported-color-schemes" content="light dark">' +
    THEME_STYLES +
    "</head>" +
    '<body class="yl-canvas" style="margin:0;padding:0;background-color:#f1e9d8;color:#221a14;' +
    "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;" +
    '-webkit-font-smoothing:antialiased;">' +
    safePreheader +
    '<table role="presentation" class="yl-canvas" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f1e9d8;padding:24px 12px;">' +
    '<tr><td align="center">' +
    '<table role="presentation" class="yl-sheet" width="100%" cellpadding="0" cellspacing="0" border="0" ' +
    'style="max-width:560px;background-color:#faf5ea;color:#221a14;border:1px solid #d8cbb4;border-radius:6px;border-collapse:separate;">' +
    '<tr><td class="yl-rule" style="padding:22px 28px 18px;border-bottom:1px solid #e3d8c4;">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
    '<td style="padding-right:10px;vertical-align:middle;">' +
    '<img src="https://yallternativeliving.com/assets/img/logo.png" alt="Y&#39;allternative Living" ' +
    'width="36" height="36" style="display:block;width:36px;height:36px;border:0;outline:none;text-decoration:none;">' +
    "</td>" +
    '<td class="yl-brand" style="vertical-align:middle;font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:18px;font-weight:400;color:#221a14;">' +
    "Y&#39;allternative Living" +
    "</td></tr></table></td></tr>" +
    '<tr><td style="padding:28px 28px 26px;">' +
    headingHtml +
    bodyHtml +
    "</td></tr>" +
    '<tr><td class="yl-rule yl-muted" style="padding:16px 28px 22px;border-top:1px solid #e3d8c4;font-size:12px;line-height:1.6;color:#5b4d3d;">' +
    resolvedFooter +
    EMAIL_FOOTER_SLOT +
    "</td></tr></table></td></tr></table></body></html>"
  );
}

/**
 * Injects a marketing footer cleanly inside the stationery sheet's footer cell.
 * Falls back to concatenation when a caller passes a raw HTML fragment.
 */
export function injectEmailFooter(html, extraFooterHtml) {
  const doc = String(html || "");
  if (!extraFooterHtml) return doc;
  if (doc.includes(EMAIL_FOOTER_SLOT)) {
    return doc.replace(EMAIL_FOOTER_SLOT, `<div style="margin-top:8px;">${extraFooterHtml}</div>`);
  }
  return `${doc}${extraFooterHtml}`;
}

/** Primary action button styled for both light and dark modes. */
export function renderEmailButton(href, label) {
  return (
    '<div style="margin:24px 0 22px;">' +
    `<a class="yl-btn" href="${escapeHtml(href)}" ` +
    'style="display:inline-block;background-color:#7f4a13;color:#faf5ea;text-decoration:none;' +
    'padding:11px 22px;border-radius:4px;font-size:14px;font-weight:600;">' +
    `${escapeHtml(label)}</a></div>`
  );
}

/** Recessed warm-paper panel for gift card codes, promo codes, or balances. */
export function renderCodeWell({ label = "", value = "", subline = "", isCode = true } = {}) {
  const valueStyle = isCode
    ? "margin:8px 0 0;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:24px;line-height:1.3;font-weight:700;letter-spacing:0.12em;color:#221a14;word-break:break-all;"
    : "margin:6px 0 0;font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:32px;line-height:1.2;font-weight:400;color:#221a14;";
  return (
    '<div class="yl-well" style="margin:22px 0;padding:20px 22px;background-color:#f1e9d8;border:1px solid #d8cbb4;border-radius:6px;text-align:center;">' +
    (label
      ? `<p class="yl-muted" style="margin:0;font-size:12px;line-height:1.4;color:#5b4d3d;letter-spacing:0.06em;">${escapeHtml(label)}</p>`
      : "") +
    `<p class="yl-heading" style="${valueStyle}">${escapeHtml(value)}</p>` +
    (subline
      ? `<p class="yl-muted" style="margin:10px 0 0;font-size:13px;line-height:1.5;color:#5b4d3d;">${escapeHtml(subline)}</p>`
      : "") +
    "</div>"
  );
}

/** Soft recessed paper block for personal gift notes (no left-border stripe). */
export function renderQuoteWell(text) {
  return (
    '<div class="yl-well" style="margin:18px 0;padding:16px 20px;background-color:#f1e9d8;border:1px solid #d8cbb4;border-radius:6px;font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:15px;line-height:1.65;font-style:italic;color:#221a14;white-space:pre-wrap;word-break:break-word;">' +
    `&ldquo;${escapeHtml(text)}&rdquo;` +
    "</div>"
  );
}

/** Standard body paragraph helper. */
export function emailP(innerHtml, { muted = false, margin = "0 0 15px" } = {}) {
  const cls = muted ? "yl-muted" : "yl-body";
  const color = muted ? "#5b4d3d" : "#221a14";
  const size = muted ? "13px" : "15px";
  return `<p class="${cls}" style="margin:${margin};font-size:${size};line-height:1.65;color:${color};">${innerHtml}</p>`;
}

/** Standard link helper matching light/dark accent tokens. */
export function emailLink(href, label) {
  return `<a class="yl-link" href="${escapeHtml(href)}" style="color:#7f4a13;text-decoration:underline;">${escapeHtml(label)}</a>`;
}

/** Muted bold section label for grouped details inside an email body. */
export function renderEmailSectionLabel(label, margin = "0 0 8px") {
  return `<p class="yl-muted" style="margin:${margin};font-size:13px;font-weight:600;color:#5b4d3d;">${escapeHtml(label)}</p>`;
}

/** Styled unordered list matching light/dark body tokens. */
export function renderEmailList(innerHtml, margin = "0", fontSize = 14, paddingLeft = 20) {
  return `<ul class="yl-body" style="margin:${margin};padding-left:${paddingLeft}px;font-size:${fontSize}px;line-height:${fontSize > 14 ? "1.65" : "1.6"};color:#221a14;">${innerHtml}</ul>`;
}

/** Standard muted shop sign-off block. */
export function renderEmailSignoff(margin = "20px 0 0") {
  return `<p class="yl-muted" style="margin:${margin};font-size:14px;line-height:1.55;color:#5b4d3d;">Y&#39;allternative Living<br>Landrum, SC</p>`;
}

/** Recessed note card with uppercase label + body text (e.g. fulfillment notes). */
export function renderEmailNoteCard(label, text) {
  return (
    '<div class="yl-well" style="margin:18px 0;padding:14px 16px;background-color:#f4ecdc;border:1px solid #d8cbb4;border-radius:4px;">' +
    `<div class="yl-subheading" style="font-size:12px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:#7f4a13;margin-bottom:6px;">${escapeHtml(label)}</div>` +
    `<p class="yl-body" style="margin:0;font-size:14px;line-height:1.55;color:#221a14;">${escapeHtml(text)}</p>` +
    "</div>"
  );
}

/** Top-ruled section divider box inside email bodies. */
export function renderEmailRuleBox(innerHtml, { padTop = 14, margin = "" } = {}) {
  const m = margin ? `${margin};` : "";
  return `<div class="yl-rule" style="border-top:1px solid #e3d8c4;padding-top:${padTop}px;${m}">${innerHtml}</div>`;
}

/** Serif H2 subheading inside an email body. */
export function renderEmailSubheading(text, margin = "18px 0 6px") {
  return `<h2 class="yl-heading" style="font-family:Georgia,&#39;Times New Roman&#39;,serif;font-size:16px;font-weight:400;margin:${margin};color:#221a14;">${escapeHtml(text)}</h2>`;
}

/** Soft recessed well box for grouped note/quote content. */
export function renderEmailWell(innerHtml, margin = "0 0 10px") {
  return `<div class="yl-well" style="margin:${margin};padding:12px 16px;background-color:#f1e9d8;border:1px solid #d8cbb4;border-radius:6px;">${innerHtml}</div>`;
}

/** Two-column key-value detail table with light/dark inline styling. */
export function renderKeyValueTable(
  rows,
  { width = 136, margin = "0 0 20px", pad = 5, nowrap = false, raw = false } = {}
) {
  const lStyle = `width:${width}px;padding:${pad}px 12px ${pad}px 0;font-size:13px;color:#5b4d3d;${nowrap ? "white-space:nowrap;" : ""}vertical-align:top;`;
  const vStyle = `padding:${pad}px 0;font-size:14px;color:#221a14;vertical-align:top;${pad === 5 ? "word-break:break-word;" : ""}`;
  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin:${margin};">` +
    rows
      .map(
        ([k, v]) =>
          `<tr><td width="${width}" class="yl-muted" style="${lStyle}">${escapeHtml(k)}</td>` +
          `<td class="yl-body" style="${vStyle}">${raw ? v : escapeHtml(v)}</td></tr>`
      )
      .join("") +
    "</table>"
  );
}

const HTML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  mdash: "\u2014",
  ndash: "\u2013",
  middot: "\u00b7",
  nbsp: " ",
  ldquo: "\u201c",
  rdquo: "\u201d",
  zwnj: "",
  times: "x",
  rarr: "->",
  hellip: "..."
};

function decodeHtmlEntities(str) {
  return String(str || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, code) => {
    const key = code.toLowerCase();
    if (Object.hasOwn(HTML_ENTITIES, key)) return HTML_ENTITIES[key];
    if (key.startsWith("#x")) {
      const cp = parseInt(key.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    if (key.startsWith("#")) {
      const cp = parseInt(key.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return m;
  });
}

/**
 * Derives a clean plain-text email body from rendered email HTML.
 *
 * Strips `<head>`, `<style>`, hidden preheader `<div>` blocks (`display:none`),
 * HTML comments (such as `EMAIL_FOOTER_SLOT`), and `<img>` tags; formats links
 * as `label: url` (omitting duplicate `url: url` and redundant `mailto:`);
 * formats two-cell table rows as `Key: Value` only when both cells have text
 * (keeping the stationery logo row clean); preserves list bullets and logical
 * line breaks; and decodes common HTML entities.
 */
export function htmlToEmailText(html) {
  let s = String(html || "");
  if (!s) return "";

  const cleanCell = (frag) =>
    frag
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
      .replace(/[ \t]+/g, " ")
      .trim();

  s = s
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(
      /<div\b[^>]*style\s*=\s*["'][^"']*display\s*:\s*none[^"']*["'][^>]*>[\s\S]*?<\/div>/gi,
      ""
    )
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<img\b[^>]*>/gi, "")
    .replace(
      /<a\b[^>]*\bhref\s*=\s*["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_, rawHref, rawLabel) => {
        const url = decodeHtmlEntities(rawHref).trim();
        const escapedLabel = rawLabel
          .replace(/<[^>]+>/g, "")
          .replace(/\s+/g, " ")
          .trim();
        const decodedLabel = decodeHtmlEntities(escapedLabel).trim();
        if (!url) return escapedLabel;
        if (!decodedLabel) return url.replace(/^mailto:/i, "");
        if (url === decodedLabel) return escapedLabel;
        if (/^mailto:/i.test(url)) {
          const addr = url.slice(7).split("?")[0];
          let decodedAddr = addr;
          try {
            decodedAddr = decodeURIComponent(addr);
          } catch {
            /* keep raw */
          }
          if (decodedAddr.toLowerCase() === decodedLabel.toLowerCase()) return escapedLabel;
          return `${escapedLabel}: ${decodedAddr}`;
        }
        return `${escapedLabel}: ${url}`;
      }
    )
    .replace(
      /<tr\b[^>]*>\s*<(t[hd])\b[^>]*>((?:(?!<\/?(?:table|tr|td|th)\b)[\s\S])*?)<\/\1>\s*<(t[hd])\b[^>]*>((?:(?!<\/?(?:table|tr|td|th)\b)[\s\S])*?)<\/\3>\s*<\/tr>/gi,
      (_m, _t1, c1, _t2, c2) => {
        const k = cleanCell(c1);
        const v = cleanCell(c2);
        const kText = decodeHtmlEntities(k).trim();
        const vText = decodeHtmlEntities(v).trim();
        if (kText && vText) return `${kText.endsWith(":") ? k : `${k}:`} ${v}\n`;
        const only = kText ? k : vText ? v : "";
        return only ? `${only}\n` : "";
      }
    )
    .replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
      const quoted = inner
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .split(/\r\n|\r|\n/)
        .map((line) => `  > ${line}`)
        .join("\n");
      return `\n${quoted}\n`;
    })
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(?:ul|ol)>(?=\s*<\/li>)/gi, "")
    .replace(/<\/?section\b[^>]*>/gi, "\n\n")
    .replace(/<\/(?:h[1-6]|p|div|tr|table|ul|ol|pre)>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  return (
    decodeHtmlEntities(s)
      .split("\n")
      .map((line) => (line.startsWith("  > ") ? line : line.replace(/[ \t]+/g, " ").trim()))
      .join("\n")
      .replace(/\n+- /g, "\n- ")
      .replace(/\n{3,}/g, "\n\n")
      .trim() + "\n"
  );
}

/**
 * Renders both the branded HTML shell and its derived plain-text body.
 */
export function renderEmail(opts) {
  const html = renderEmailShell(opts);
  return { html, text: htmlToEmailText(html) };
}
