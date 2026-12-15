import { Fragment, type ReactNode } from "react";
import { curlInline, dropBlockMarks, parseInline, parseNote, type Block, type Inline } from "../lib/note-markdown";
import "./rich-note.css";

// SHARED FILE. The reference copy is space/web; every other app's copy is written by
// ~/Developer/tools/rich-note/sync.mjs. Change it in Space, then sync.
// Contract: ~/Developer/docs/design/notes-markdown.md

type Options = { noLinks?: boolean; curl?: boolean; mentionClass?: string };

function inlineNodes(nodes: Inline[], opts: Options): ReactNode[] {
  return nodes.map((n, i) => {
    if (n.t === "text") return <Fragment key={i}>{n.v}</Fragment>;
    if (n.t === "code") return <code key={i}>{n.v}</code>;
    if (n.t === "mention") return <span key={i} className={opts.mentionClass}>@{n.name}</span>;
    const children = inlineNodes(n.c, opts);
    if (n.t === "link") {
      return opts.noLinks
        ? <Fragment key={i}>{children}</Fragment>
        : <a key={i} href={n.href} target="_blank" rel="noopener noreferrer">{children}</a>;
    }
    const Tag = n.t;
    return <Tag key={i}>{children}</Tag>;
  });
}

// A note sits under its screen's own heading, so its headings start at h3.
const HEADING_TAGS = { 1: "h3", 2: "h4", 3: "h5" } as const;

function blockNodes(blocks: Block[], opts: Options): ReactNode[] {
  const inline = (c: Inline[]) => inlineNodes(opts.curl ? curlInline(c) : c, opts);
  return blocks.map((b, i) => {
    if (b.t === "list") {
      const items = b.items.map((item, n) => <li key={n}>{inline(item.c)}{blockNodes(item.sub, opts)}</li>);
      return b.ordered ? <ol key={i} start={b.start}>{items}</ol> : <ul key={i}>{items}</ul>;
    }
    if (b.t === "quote") return <blockquote key={i}>{inline(b.c)}</blockquote>;
    if (b.t === "h") {
      const Tag = HEADING_TAGS[b.level];
      return <Tag key={i}>{inline(b.c)}</Tag>;
    }
    // A div, not a p: an app's own paragraph rules would restyle the note.
    return <div key={i}>{inline(b.c)}</div>;
  });
}

/** Text a person typed, shown as markdown. Output is React elements throughout: no HTML
 *  is ever parsed, so a note cannot inject anything.
 *
 *  By default it renders a `<div>`, so its host must be a div, dd or li, never a p or span.
 *  `inline` is for a row or a clamped preview: emphasis and links only, in a `<span>`.
 *  `noLinks` is for a host that is itself a link or a button.
 *  `mentionClass` styles an `@[Name](id)` mention, in an app that has them.
 *  `curl` curls straight quotes, for a face that draws them slanted. */
export function RichNote({ text, inline, className, ...opts }: Options & {
  text: string;
  inline?: boolean;
  className?: string;
}) {
  const extra = className ? ` ${className}` : "";
  if (inline) {
    const nodes = parseInline(dropBlockMarks(text.trim()));
    return <span className={`rich-note-inline${extra}`}>{inlineNodes(opts.curl ? curlInline(nodes) : nodes, opts)}</span>;
  }
  return <div className={`rich-note${extra}`}>{blockNodes(parseNote(text), opts)}</div>;
}
