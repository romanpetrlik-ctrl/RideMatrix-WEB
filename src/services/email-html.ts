/**
 * Renders customer email templates as styled HTML plus a plain-text alternative.
 *
 * Templates are plain text with one markup extension: `[[button:Label|https://url]]` renders a call-to-action
 * button. The markup is parsed from the *template* before placeholder values are substituted, so a customer-supplied
 * value (for example a passenger name) can never create a button or link target of its own. Remaining http(s) URLs
 * in the text are turned into links.
 */

export type EmailSegment =
  | { kind: "text"; text: string }
  | { kind: "button"; label: string; url: string };

export type EmailOperatorDetails = {
  operatorName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  websiteUrl?: string | null;
  logoUrl?: string | null;
};

const BUTTON_MARKUP = /\[\[button:([^\]|]*)\|([^\]]*)\]\]/g;
const URL_PATTERN = /https?:\/\/[^\s<>"'\uE000-\uE006]+/g;
const INLINE_TAG = /<(\/?)(b|strong|i|em|u)>|<br\s*\/?>/gi;
const INLINE_SENTINEL = /[\uE000-\uE006]/g;
/** Private-use markers for the allowed inline tags; they are only ever produced from the template, never from values. */
const OPEN_MARK = { b: "\uE000", i: "\uE002", u: "\uE004" } as const;
const CLOSE_MARK = { b: "\uE001", i: "\uE003", u: "\uE005" } as const;
const BREAK_MARK = "\uE006";
const MARK_TAG: Record<string, { tag: "b" | "i" | "u"; open: boolean } | undefined> = {
  "\uE000": { tag: "b", open: true }, "\uE001": { tag: "b", open: false },
  "\uE002": { tag: "i", open: true }, "\uE003": { tag: "i", open: false },
  "\uE004": { tag: "u", open: true }, "\uE005": { tag: "u", open: false }
};
const FONT_STACK = "-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',Arial,sans-serif";
const ACCENT = "#1a56db";

export function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character] ?? character);
}

export function safeHttpUrl(value: string): string | null {
  const candidate = value.trim();
  if (!/^https?:\/\//i.test(candidate) || /[\s<>"']/.test(candidate)) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Substitutes placeholders into a text part. Only `<b>`, `<strong>`, `<i>`, `<em>`, `<u>` and `<br>` written in the
 * template itself are kept (as markers); anything a placeholder value contains stays plain, escaped text.
 */
function substituteWithInlineMarkup(text: string, substitute: (value: string) => string): string {
  let result = "";
  let cursor = 0;
  const plain = (value: string) => substitute(value).replace(INLINE_SENTINEL, "");
  for (const match of text.matchAll(INLINE_TAG)) {
    const index = match.index ?? 0;
    result += plain(text.slice(cursor, index));
    if (match[2]) {
      const tag = ({ strong: "b", em: "i" } as Record<string, "b" | "i" | "u">)[match[2].toLowerCase()] ?? (match[2].toLowerCase() as "b" | "i" | "u");
      result += match[1] ? CLOSE_MARK[tag] : OPEN_MARK[tag];
    } else {
      result += BREAK_MARK;
    }
    cursor = index + match[0].length;
  }
  return result + plain(text.slice(cursor));
}

/** Splits a template into text and button segments, substituting placeholder values into each part separately. */
export function parseEmailTemplate(template: string, substitute: (value: string) => string): EmailSegment[] {
  const segments: EmailSegment[] = [];
  let cursor = 0;
  for (const match of template.matchAll(BUTTON_MARKUP)) {
    const index = match.index ?? 0;
    if (index > cursor) segments.push({ kind: "text", text: substituteWithInlineMarkup(template.slice(cursor, index), substitute) });
    const label = substitute(match[1]).replace(INLINE_SENTINEL, "").replace(/\s+/g, " ").trim();
    const url = substitute(match[2]).trim();
    const safeUrl = safeHttpUrl(url);
    // A button without a URL (e.g. an unset website) is dropped; an unsafe URL degrades to its label.
    if (safeUrl && label) segments.push({ kind: "button", label, url: safeUrl });
    else if (url && label) segments.push({ kind: "text", text: label });
    cursor = index + match[0].length;
  }
  if (cursor < template.length) segments.push({ kind: "text", text: substituteWithInlineMarkup(template.slice(cursor), substitute) });
  return segments;
}

export function plainTextSegments(text: string): EmailSegment[] {
  return [{ kind: "text", text }];
}

export function emailSegmentsToText(segments: EmailSegment[]): string {
  return segments
    .map((segment) => segment.kind === "button"
      ? `${segment.label}: ${segment.url}`
      : segment.text.replace(new RegExp(BREAK_MARK, "g"), "\n").replace(INLINE_SENTINEL, ""))
    .join("");
}

function linkLabel(url: string): string {
  if (url.length <= 45) return url;
  try {
    const parsed = new URL(url);
    return `${parsed.host}/…`;
  } catch {
    return `${url.slice(0, 40)}…`;
  }
}

function linkify(text: string): string {
  let html = "";
  let cursor = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const index = match.index ?? 0;
    const trimmed = match[0].replace(/[.,;:!?)\]]+$/, "");
    const safeUrl = safeHttpUrl(trimmed);
    html += escapeEmailHtml(text.slice(cursor, index));
    html += safeUrl
      ? `<a href="${escapeEmailHtml(safeUrl)}" style="color:${ACCENT};text-decoration:underline;word-break:break-all">${escapeEmailHtml(linkLabel(trimmed))}</a>`
      : escapeEmailHtml(trimmed);
    cursor = index + trimmed.length;
  }
  return html + escapeEmailHtml(text.slice(cursor));
}

function applyInlineMarks(html: string): string {
  const open: string[] = [];
  const out = html.replace(INLINE_SENTINEL, (mark) => {
    if (mark === BREAK_MARK) return "<br>";
    const info = MARK_TAG[mark];
    if (!info) return "";
    if (info.open) { open.push(info.tag); return `<${info.tag}>`; }
    if (open[open.length - 1] !== info.tag) return "";
    open.pop();
    return `</${info.tag}>`;
  });
  return out + open.reverse().map((tag) => `</${tag}>`).join("");
}

function renderParagraphs(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\n+|\n+$/g, ""))
    .filter((block) => block.replace(INLINE_SENTINEL, "").trim())
    .map((block) => `<p style="margin:0 0 16px;font-family:${FONT_STACK};font-size:16px;line-height:1.5;color:#222222">${applyInlineMarks(linkify(block).replace(/\n/g, "<br>"))}</p>`)
    .join("");
}

function renderButton(label: string, url: string): string {
  const href = escapeEmailHtml(url);
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 20px"><tr>` +
    `<td align="center" bgcolor="${ACCENT}" style="border-radius:6px;background-color:${ACCENT}">` +
    `<a href="${href}" target="_blank" style="display:inline-block;padding:12px 24px;font-family:${FONT_STACK};font-size:16px;font-weight:600;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:6px">${escapeEmailHtml(label)}</a>` +
    `</td></tr></table>`;
}

export function renderEmailSegmentsHtml(segments: EmailSegment[]): string {
  return segments
    .map((segment) => segment.kind === "button" ? renderButton(segment.label, segment.url) : renderParagraphs(segment.text))
    .join("");
}

function renderFooter(operator: EmailOperatorDetails): string {
  const lines: string[] = [];
  const name = operator.operatorName?.trim();
  if (name) lines.push(`<strong>${escapeEmailHtml(name)}</strong>`);
  const email = operator.contactEmail?.trim();
  if (email) {
    lines.push(`Email: <a href="mailto:${escapeEmailHtml(encodeURIComponent(email).replace(/%40/g, "@"))}" style="color:#555555">${escapeEmailHtml(email)}</a>`);
  }
  const phone = operator.contactPhone?.trim();
  if (phone) lines.push(`Phone: ${escapeEmailHtml(phone)}`);
  const website = operator.websiteUrl?.trim();
  if (website) {
    const safe = safeHttpUrl(website);
    lines.push(safe
      ? `Website: <a href="${escapeEmailHtml(safe)}" style="color:#555555">${escapeEmailHtml(website)}</a>`
      : `Website: ${escapeEmailHtml(website)}`);
  }
  if (!lines.length) return "";
  return `<tr><td style="padding:20px 32px;background-color:#f7f8fa;border-top:1px solid #e5e7eb;border-radius:0 0 8px 8px;font-family:${FONT_STACK};font-size:13px;line-height:1.6;color:#555555">${lines.join("<br>")}</td></tr>`;
}

export function renderEmailHtml(segments: EmailSegment[], operator: EmailOperatorDetails): string {
  const logo = operator.logoUrl && safeHttpUrl(operator.logoUrl)
    ? `<img src="${escapeEmailHtml(operator.logoUrl)}" alt="${escapeEmailHtml(operator.operatorName?.trim() || "Operator logo")}" style="display:block;max-width:180px;max-height:80px;border:0">`
    : operator.operatorName?.trim()
      ? `<span style="font-family:${FONT_STACK};font-size:20px;font-weight:700;color:#222222">${escapeEmailHtml(operator.operatorName.trim())}</span>`
      : "";
  const header = logo
    ? `<tr><td style="padding:24px 32px 8px">${logo}</td></tr>`
    : "";
  return `<div style="margin:0;padding:24px 12px;background-color:#f1f3f6">` +
    `<table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="max-width:600px;margin:0 auto;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:8px">` +
    header +
    `<tr><td style="padding:24px 32px 8px">${renderEmailSegmentsHtml(segments)}</td></tr>` +
    renderFooter(operator) +
    `</table></div>`;
}

/** The plain-text alternative: raw links, plus the operator contact lines. */
export function renderEmailText(segments: EmailSegment[], operator: EmailOperatorDetails): string {
  const signature = [
    operator.operatorName?.trim(),
    operator.contactEmail?.trim() ? `Email: ${operator.contactEmail.trim()}` : "",
    operator.contactPhone?.trim() ? `Phone: ${operator.contactPhone.trim()}` : "",
    operator.websiteUrl?.trim() ? `Website: ${operator.websiteUrl.trim()}` : ""
  ].filter((value): value is string => Boolean(value));
  return [emailSegmentsToText(segments).trim(), ...signature].filter(Boolean).join("\n\n");
}
