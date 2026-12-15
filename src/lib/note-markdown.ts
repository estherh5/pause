// Markdown for text a person typed into a note field. Pure and dependency-free: the
// component, the HTML email and the plain-text preview all read the same tree.
//
// SHARED FILE. The reference copy is space/web; every other app's copy is written by
// ~/Developer/tools/rich-note/sync.mjs. Change it in Space, then sync.
// Contract: ~/Developer/docs/design/notes-markdown.md

import { tokenizeLinks } from "./linkify.js";

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong" | "em" | "del"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] }
  // `@[Name](id)`: a person, for an app whose notes can mention one. `v` is what was typed.
  | { t: "mention"; v: string; name: string; id: string };

export type ListItem = { c: Inline[]; sub: Block[] };

export type Block =
  | { t: "p" | "quote"; c: Inline[] }
  | { t: "h"; level: 1 | 2 | 3; c: Inline[] }
  | { t: "list"; ordered: boolean; start: number; items: ListItem[] };

// At one position the first alternative wins, so code comes first (a backticked `**x**`
// stays literal) and addresses come before emphasis (an underscore in a URL is not italic).
// Emphasis marks must hug their words and, for the single marks, sit outside a word:
// `3 * 4 * 5`, `2*3*4` and `snake_case_name` are ordinary writing.
const INLINE_RE = new RegExp(
  [
    "`[^`\\n]+`",
    "@?\\[[^\\]\\n]+\\]\\((?:[^\\s()]|\\([^\\s()]*\\))+\\)",
    "(?:https?:\\/\\/|www\\.)[^\\s<]+",
    "\\*\\*(?=\\S)[^\\n]+?(?<=\\S)\\*\\*(?!\\*)",
    "~~(?=\\S)[^~\\n]+(?<=\\S)~~",
    "(?<![\\w*])\\*(?=[^\\s*])[^*\\n]+(?<=\\S)\\*(?![\\w*])",
    "(?<![\\w_])_(?=[^\\s_])[^\\n]*?(?<=[^\\s_])_(?![\\w_])",
  ].join("|"),
  "g",
);
const MD_LINK_RE = /^@?\[([^\]\n]+)\]\((.+)\)$/;
const SAFE_HREF_RE = /^(https?:\/\/|mailto:)/i;

// The link helper accepts any dotted pair of words, which turns a missing space
// ("10mg.Take") into a link. A bare domain in a note needs an ending people really type.
const BARE_TLD_RE = /^[^/]+\.(com|org|net|edu|gov|io|app|dev|ai|co|tv)(\/|$)/i;
const EXPLICIT_RE = /^(https?:\/\/|www\.)/i;

function pushText(out: Inline[], v: string) {
  if (!v) return;
  const last = out.at(-1);
  if (last?.t === "text") last.v += v;
  else out.push({ t: "text", v });
}

function pushLinked(out: Inline[], text: string, inLink: boolean) {
  if (inLink) return pushText(out, text);
  for (const tok of tokenizeLinks(text)) {
    if (tok.type === "link" && (EXPLICIT_RE.test(tok.value) || BARE_TLD_RE.test(tok.value))) {
      out.push({ t: "link", href: tok.href, c: [{ t: "text", v: tok.value }] });
    } else pushText(out, tok.value);
  }
}

/** Splits text into formatted runs. `inLink` stops a link from being made inside another. */
export function parseInline(text: string, inLink = false): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const token = m[0];
    pushLinked(out, text.slice(last, m.index), inLink);
    last = m.index + token.length;
    if (token[0] === "`") out.push({ t: "code", v: token.slice(1, -1) });
    else if (token[0] === "[" || token[0] === "@") {
      const [, label, href] = MD_LINK_RE.exec(token)!;
      if (token[0] === "@") {
        out.push({ t: "mention", v: token, name: label, id: href });
        continue;
      }
      // Only http(s) and mailto reach the page; anything else shows as it was typed.
      if (inLink || !SAFE_HREF_RE.test(href)) pushText(out, token);
      else out.push({ t: "link", href, c: parseInline(label, true) });
    } else if (token.startsWith("**")) out.push({ t: "strong", c: parseInline(token.slice(2, -2), inLink) });
    else if (token.startsWith("~~")) out.push({ t: "del", c: parseInline(token.slice(2, -2), inLink) });
    else if (token[0] === "*" || token[0] === "_") out.push({ t: "em", c: parseInline(token.slice(1, -1), inLink) });
    else pushLinked(out, token, inLink);
  }
  pushLinked(out, text.slice(last), inLink);
  return out;
}

const HEADING_RE = /^ {0,3}(#{1,6})\s+(.+)$/;
const QUOTE_RE = /^\s*>\s?/;
const ITEM_RE = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;

type Row = { indent: number; ordered: boolean; start: number; text: string };

function listBlocks(rows: Row[]): Block[] {
  const out: Extract<Block, { t: "list" }>[] = [];
  const base = rows[0].indent;
  let nested: Row[] = [];
  const closeNested = () => {
    if (nested.length) out.at(-1)!.items.at(-1)!.sub = listBlocks(nested);
    nested = [];
  };
  for (const row of rows) {
    if (row.indent >= base + 2) {
      nested.push(row);
      continue;
    }
    closeNested();
    const item: ListItem = { c: parseInline(row.text), sub: [] };
    const current = out.at(-1);
    if (current && current.ordered === row.ordered) current.items.push(item);
    else out.push({ t: "list", ordered: row.ordered, start: row.start, items: [item] });
  }
  closeNested();
  return out;
}

/** Blank lines at a paragraph's edge sit beside a block that has its own margin. */
function trimBlankEdges(lines: string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start++;
  while (end > start && !lines[end - 1].trim()) end--;
  return lines.slice(start, end).join("\n");
}

/** Groups lines into headings, quotes, lists and paragraphs. Line breaks inside a
 *  paragraph stay in its text, so what was typed on two lines shows on two lines. */
export function parseNote(text: string): Block[] {
  const blocks: Block[] = [];
  let lines: string[] = [];
  let quote: string[] = [];
  let rows: Row[] = [];
  const flush = () => {
    const p = trimBlankEdges(lines);
    if (p) blocks.push({ t: "p", c: parseInline(p) });
    const q = trimBlankEdges(quote);
    if (q) blocks.push({ t: "quote", c: parseInline(q) });
    if (rows.length) blocks.push(...listBlocks(rows));
    lines = [];
    quote = [];
    rows = [];
  };
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const heading = HEADING_RE.exec(line);
    const item = heading ? null : ITEM_RE.exec(line);
    if (heading) {
      flush();
      blocks.push({ t: "h", level: Math.min(heading[1].length, 3) as 1 | 2 | 3, c: parseInline(heading[2]) });
    } else if (item) {
      if (!rows.length) flush();
      const ordered = /\d/.test(item[2]);
      rows.push({
        indent: item[1].replace(/\t/g, "    ").length,
        ordered,
        start: ordered ? parseInt(item[2], 10) : 1,
        text: item[3],
      });
    } else if (rows.length && /^\s{2,}\S/.test(line)) {
      rows.at(-1)!.text += `\n${line.trim()}`;
    } else if (QUOTE_RE.test(line)) {
      if (!quote.length) flush();
      quote.push(line.replace(QUOTE_RE, ""));
    } else {
      if (!lines.length) flush();
      lines.push(line);
    }
  }
  flush();
  return blocks;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

function inlineHtml(nodes: Inline[]): string {
  return nodes.map((n) => {
    if (n.t === "text") return escapeHtml(n.v).replace(/\n/g, "<br>");
    if (n.t === "mention") return escapeHtml(`@${n.name}`);
    if (n.t === "code") return `<code>${escapeHtml(n.v)}</code>`;
    if (n.t === "link") return `<a href="${escapeHtml(n.href)}" style="color:inherit">${inlineHtml(n.c)}</a>`;
    return `<${n.t}>${inlineHtml(n.c)}</${n.t}>`;
  }).join("");
}

function blockHtml(b: Block): string {
  if (b.t === "list") {
    const tag = b.ordered ? "ol" : "ul";
    const start = b.ordered && b.start !== 1 ? ` start="${b.start}"` : "";
    const items = b.items.map((i) => `<li>${inlineHtml(i.c)}${i.sub.map(blockHtml).join("")}</li>`).join("");
    return `<${tag}${start} style="margin:0 0 12px;padding-left:22px">${items}</${tag}>`;
  }
  if (b.t === "h") return `<p style="margin:16px 0 4px"><strong>${inlineHtml(b.c)}</strong></p>`;
  if (b.t === "quote") {
    return `<blockquote style="margin:0 0 12px;padding-left:12px;border-left:1px solid">${inlineHtml(b.c)}</blockquote>`;
  }
  return `<p style="margin:0 0 12px">${inlineHtml(b.c)}</p>`;
}

/** The note as HTML for an email body. Everything typed is escaped. */
export function noteToHtml(text: string): string {
  return parseNote(text).map(blockHtml).join("");
}

function inlineText(nodes: Inline[]): string {
  return nodes.map((n) => (n.t === "mention" ? `@${n.name}` : "v" in n ? n.v : inlineText(n.c))).join("");
}

function blockText(b: Block, indent = ""): string {
  if (b.t !== "list") return inlineText(b.c);
  return b.items.map((item, i) => {
    const marker = b.ordered ? `${b.start + i}.` : "-";
    return [`${indent}${marker} ${inlineText(item.c)}`, ...item.sub.map((s) => blockText(s, `${indent}  `))].join("\n");
  }).join("\n");
}

/** The note's words without its marks, for titles, aria labels, metadata and push. */
export function noteToText(text: string): string {
  return parseNote(text).map((b) => blockText(b)).join("\n");
}

/** Drops heading and quote marks, which mean nothing in a one-line row. */
export function dropBlockMarks(text: string): string {
  return text.replace(/^ {0,3}#{1,6}\s+(?=\S)/gm, "").replace(/^\s*>\s?/gm, "");
}

// A quote opens at the start, after a space, an opening bracket or a dash, or after
// another opening quote; everywhere else it closes (and ' becomes the apostrophe).
const OPENS_AFTER = /[\s([{—–“‘-]/;

/** Curls straight quotes for a face that draws them slanted. Display only: the stored
 *  note keeps what was typed, and code and bare addresses are left alone. */
export function curlInline(nodes: Inline[], state: { before?: string } = {}): Inline[] {
  return nodes.map((n): Inline => {
    if (n.t === "code" || n.t === "mention") {
      state.before = n.v.at(-1);
      return n;
    }
    if (n.t !== "text") return { ...n, c: curlInline(n.c, state) };
    let v = "";
    for (const ch of n.v) {
      const open = state.before === undefined || OPENS_AFTER.test(state.before);
      const shown = ch === '"' ? (open ? "“" : "”") : ch === "'" ? (open ? "‘" : "’") : ch;
      v += shown;
      state.before = shown;
    }
    return { t: "text", v };
  });
}
