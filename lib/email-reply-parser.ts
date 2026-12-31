// Extracts the user's newly-typed text from an inbound email reply, discarding
// the quoted history, and detects auto-responders. Pure and dependency-free.

// Sentinel placed at the TOP of every outbound body. Mail clients quote the
// whole received message below the user's reply, so cutting at this line keeps
// only what they typed.
export const REPLY_SEPARATOR = "––– Reply above this line –––";

// The "On <date> <someone> wrote:" attribution a mail client writes above the
// quoted block. Gmail wraps it onto a second line and Apple Mail quotes it
// behind "> ". Bounded so it cannot swallow real prose that merely opens with
// "On": lazily, at most 400 characters, and never across a blank line (an
// attribution wraps, it does not contain empty lines).
export const WRAPPED_ATTRIBUTION = /^(?:>\s*)?On\s(?:[^\n]|\n(?!\n)){0,400}?\bwrote:[ \t]*$/m;

// Everything from the earliest of these down is the client's, not the user's:
// the attribution, forwarded-message headers, and the signature or mobile
// footer that sits between the reply and the quote. They run AFTER a sentinel
// cut too, because the sentinel is quoted BELOW the attribution and signature.
const CUT_MARKERS: RegExp[] = [
  WRAPPED_ATTRIBUTION,
  /^-{2,}\s*Original Message\s*-{2,}$/im,
  /^_{5,}$/m,
  /^From:\s.+$/m,
  /^-- ?$/m,
  /^Sent from my \S.*$/im,
  /^Get Outlook for .*$/im,
];

export function stripQuotedReply(rawText: string): string {
  let text = rawText.replace(/\r\n/g, "\n").replace(/\uFEFF/g, "");
  const sepIdx = text.indexOf(REPLY_SEPARATOR);
  if (sepIdx !== -1) text = text.slice(0, sepIdx);
  let cut = text.length;
  for (const re of CUT_MARKERS) {
    const m = re.exec(text);
    if (m && m.index < cut) cut = m.index;
  }
  const lines = text.slice(0, cut).split("\n");
  while (lines.length && /^\s*(>.*)?$/.test(lines[lines.length - 1])) lines.pop();
  return lines.join("\n").trim();
}

export function isAutoReply(headers: Record<string, string>): boolean {
  const get = (k: string) => (headers[k] ?? headers[k.toLowerCase()] ?? "").toLowerCase();
  const autoSubmitted = get("Auto-Submitted");
  if (autoSubmitted && autoSubmitted !== "no") return true;
  const precedence = get("Precedence");
  if (precedence === "bulk" || precedence === "auto_reply" || precedence === "junk") return true;
  if (get("X-Autoreply") === "yes" || get("X-Autorespond")) return true;
  return false;
}

// Only letters and digits are compared: the plain and HTML copies differ in breaks, link targets and emphasis marks.
const letters = (s: string) => s.replace(/<(?:https?:|mailto:|tel:)[^>]*>|\[image:[^\]]*\]|&#?\w+;/g, "").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/** The text of the signature Gmail marks in the HTML copy, or null. One inside the quoted history is not this reply's. */
export function htmlSignature(html: string): string | null {
  const own = html.split(/class="[^"]*\bgmail_quote\b/)[0];
  const open = /<div[^>]*class="[^"]*\bgmail_signature(?![\w-])[^>]*>/.exec(own);
  if (!open) return null;
  const inside = own.slice(open.index + open[0].length);
  let depth = 1, end = inside.length;
  for (const tag of inside.matchAll(/<(\/?)div\b[^>]*>/g)) {
    depth += tag[1] ? -1 : 1;
    if (!depth) { end = tag.index; break; }
  }
  return inside.slice(0, end).replace(/<[^>]*>/g, " ");
}

/** Drops the sender's own signature: the lines matching the one marked in the HTML copy. Without a match, Gmail can send
 *  one with no "-- " line above it, so nothing marks it except that the last paragraph ends with the sender's address.
 *  One line alone is kept: it can be the answer. */
export function stripOwnSignature(text: string, address: string, signature: string | null = null): string {
  const wanted = letters(signature ?? "");
  if (wanted) {
    const all = text.trimEnd().split("\n");
    for (let i = all.length - 1; i >= 0; i--) {
      if (letters(all.slice(i).join("\n")) === wanted) return all.slice(0, i).join("\n").trim();
    }
  }
  const lines = text.trimEnd().split("\n").map((l) => l.trim());
  const start = lines.lastIndexOf("") + 1;
  const last = lines[lines.length - 1].replace(/^<(.*)>$/, "$1");
  if (lines.length - start < 2 || last.toLowerCase() !== address.toLowerCase()) return text;
  return text.split("\n").slice(0, start).join("\n").trim();
}

