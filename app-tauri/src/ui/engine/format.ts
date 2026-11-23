// Output formatting for the AI-edited text.
//
// The model answers in a small Markdown subset (headings, bold/italic, "- " and
// "1. " lists, paragraphs). We never paste that raw: it is parsed here and
// rendered deterministically, which also fixes the "empty line under every
// paragraph" problem — models separate paragraphs with "\n\n", and pasting
// that into Word/Zalo/Gmail produces an empty paragraph each time.
//
//   rich     → HTML (real bold, lists, headings in Word/Outlook/Gmail/Docs)
//              + a clean plain-text fallback for apps that ignore HTML
//   markdown → Markdown source, one block per line, no blank lines
//   plain    → plain text, no markup symbols, no blank lines

export type OutputFormat = "rich" | "markdown" | "plain";

export const FORMAT_OPTIONS: { id: OutputFormat; label: string; hint: string }[] = [
  {
    id: "rich",
    label: "Đẹp (định dạng thật)",
    hint: "In đậm ý chính, danh sách, số thứ tự, tiêu đề — dán vào Word, Outlook, Gmail, Google Docs, Notion giữ nguyên định dạng. Ứng dụng chỉ nhận chữ (Zalo, Notepad…) tự nhận bản chữ thuần gọn gàng.",
  },
  {
    id: "markdown",
    label: "Markdown",
    hint: "Ký hiệu **đậm**, - danh sách, ## tiêu đề — cho Obsidian, GitHub, ChatGPT, trình soạn Markdown.",
  },
  {
    id: "plain",
    label: "Chữ thuần",
    hint: "Không định dạng, không ký hiệu — hợp chat, tin nhắn, ô nhập đơn giản.",
  },
];

type Inline = string; // raw markdown inline text
type Block =
  | { t: "h"; level: number; text: Inline }
  | { t: "p"; text: Inline }
  | { t: "li"; ordered: boolean; n: number; depth: number; text: Inline };

/** Normalize line endings/whitespace and drop wrappers the model may add. */
function normalize(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/[​-‍﻿]/g, "")
    .replace(/ /g, " ")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .trim();
}

function parse(md: string): Block[] {
  const blocks: Block[] = [];
  for (const raw of normalize(md).split("\n")) {
    if (!raw.trim()) continue; // blank lines carry no meaning here → never become empty paragraphs
    const indent = raw.match(/^\s*/)![0].replace(/\t/g, "  ").length;
    const line = raw.trim();
    let m: RegExpMatchArray | null;
    if ((m = line.match(/^(#{1,6})\s+(.+?)\s*#*$/))) {
      blocks.push({ t: "h", level: m[1].length, text: m[2] });
    } else if ((m = line.match(/^[-*+•●▪]\s+(.+)$/))) {
      blocks.push({ t: "li", ordered: false, n: 0, depth: indent >= 2 ? 1 : 0, text: m[1] });
    } else if ((m = line.match(/^(\d{1,3})[.)]\s+(.+)$/))) {
      blocks.push({ t: "li", ordered: true, n: Number(m[1]), depth: indent >= 2 ? 1 : 0, text: m[2] });
    } else if (/^([-*_])\1{2,}$/.test(line)) {
      continue; // horizontal rule → dropped
    } else {
      blocks.push({ t: "p", text: line });
    }
  }
  return blocks;
}

/** Remove inline markup for plain text. */
function stripInline(s: Inline): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/(^|[^*\w])\*(?!\s)(.+?)(?<!\s)\*(?!\w)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1");
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** Markdown inline → safe HTML (text is escaped first; only our own tags are emitted). */
function inlineHtml(s: Inline): string {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/__(.+?)__/g, "<b>$1</b>")
    .replace(/(^|[^*\w])\*(?!\s)(.+?)(?<!\s)\*(?!\w)/g, "$1<i>$2</i>")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1");
}

const hasInlineMarkup = (s: string) => /\*\*.+?\*\*|__.+?__|(^|[^*\w])\*(?!\s).+?(?<!\s)\*(?!\w)/.test(s);

export function toPlain(md: string): string {
  const out: string[] = [];
  for (const b of parse(md)) {
    if (b.t === "li") out.push(`${"   ".repeat(b.depth)}${b.ordered ? `${b.n}.` : "-"} ${stripInline(b.text)}`);
    else out.push(stripInline(b.text));
  }
  return out.join("\n");
}

export function toMarkdown(md: string): string {
  const out: string[] = [];
  for (const b of parse(md)) {
    if (b.t === "h") out.push(`${"#".repeat(Math.max(2, Math.min(4, b.level)))} ${b.text}`);
    else if (b.t === "li") out.push(`${"   ".repeat(b.depth)}${b.ordered ? `${b.n}.` : "-"} ${b.text}`);
    else out.push(b.text);
  }
  return out.join("\n");
}

const FONT = "font-family:Calibri,'Segoe UI',Arial,sans-serif;font-size:11pt;line-height:1.35";

export function toHtml(md: string): string {
  const blocks = parse(md);
  const html: string[] = [];
  // stack of open lists; `li` = an <li> of that list is still open (a sub-list nests inside it)
  const open: { ordered: boolean; li: boolean }[] = [];
  const closeTo = (depth: number) => {
    while (open.length > depth) {
      const l = open.pop()!;
      if (l.li) html.push("</li>");
      html.push(l.ordered ? "</ol>" : "</ul>");
    }
  };
  for (const b of blocks) {
    if (b.t !== "li") {
      closeTo(0);
      if (b.t === "h") {
        // "#"/"##" → h2, deeper → h3/h4 (a dictation is never a page title, so no h1)
        const lv = b.level <= 2 ? 2 : Math.min(4, b.level);
        const size = lv === 2 ? "14pt" : lv === 3 ? "12.5pt" : "11.5pt";
        html.push(`<h${lv} style="margin:8pt 0 3pt 0;font-size:${size};font-weight:bold">${inlineHtml(b.text)}</h${lv}>`);
      } else {
        html.push(`<p style="margin:0 0 4pt 0">${inlineHtml(b.text)}</p>`);
      }
      continue;
    }
    // a sub-item needs a parent item; without one it is treated as top level
    const depth = b.depth > 0 && open.length >= 1 ? 2 : 1;
    closeTo(depth);
    if (open.length === depth && open[depth - 1].ordered !== b.ordered) closeTo(depth - 1);
    if (open.length === depth && open[depth - 1].li) {
      html.push("</li>");
      open[depth - 1].li = false;
    }
    while (open.length < depth) {
      const nested = open.length > 0;
      open.push({ ordered: b.ordered, li: false });
      const start = b.ordered && b.n > 1 ? ` start="${b.n}"` : "";
      const margin = nested ? "0" : "0 0 4pt 0";
      html.push(b.ordered ? `<ol${start} style="margin:${margin};padding-left:24pt">` : `<ul style="margin:${margin};padding-left:24pt">`);
    }
    html.push(`<li style="margin:0">${inlineHtml(b.text)}`);
    open[depth - 1].li = true;
  }
  closeTo(0);
  return `<div style="${FONT}">${html.join("")}</div>`;
}

export interface Rendered {
  /** what is typed/pasted as text (also the fallback for apps without HTML) */
  text: string;
  /** rich HTML version — only when the result actually has structure or emphasis */
  html?: string;
  /** a single paragraph (inline insertion: a trailing space makes sense) */
  inline: boolean;
}

/** Turn the model's answer into what gets inserted for the chosen format. */
export function render(md: string, format: OutputFormat, rtl = false): Rendered {
  const r = renderLtr(md, format);
  // Arabic / Hebrew / Persian output: right-to-left paragraphs in Word/Gmail
  if (rtl && r.html) r.html = r.html.replace(/^<(div|span) style="/, '<$1 dir="rtl" style="text-align:right;');
  return r;
}

function renderLtr(md: string, format: OutputFormat): Rendered {
  const blocks = parse(md);
  const inline = blocks.length <= 1 && (blocks[0]?.t ?? "p") === "p";
  if (format === "markdown") return { text: toMarkdown(md), inline };
  const text = toPlain(md);
  if (format === "plain") return { text, inline };
  // rich: a single plain sentence stays plain (an HTML <p> would add a line
  // break in Word when inserted mid-line); a single sentence with emphasis
  // keeps the emphasis but without the paragraph wrapper.
  if (inline && !hasInlineMarkup(blocks[0]?.text ?? "")) return { text, inline };
  if (inline) return { text, inline, html: `<span style="${FONT}">${inlineHtml(blocks[0].text)}</span>` };
  return { text, inline, html: toHtml(md) };
}
