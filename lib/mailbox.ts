/* One mailbox out of an address header, or null. The sender check depends on this, so it fails closed: quoted
   strings and comments are dropped first (a display name may hold anything, including another address), then the
   header must be exactly one address, either bare or in the final angle brackets. Lowercased; no alias guessing. */
export function singleMailbox(header: unknown): string | null {
  if (typeof header !== 'string') return null; // a provider payload can hold anything; one place decides
  let rest = '', quoted = false, depth = 0;
  for (let i = 0; i < header.length; i++) {
    const c = header[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (depth) {
      if (c === '\\') i++;
      else if (c === '(') depth++;
      else if (c === ')') depth--;
    } else if (c === '"') { quoted = true; rest += '""'; }
    else if (c === '(') depth++;
    else rest += c;
  }
  if (quoted || depth) return null;
  rest = rest.trim();
  const bare = /^[^\s@,;<>"()]+@[^\s@,;<>"()]+$/;
  const angled = /^[^<>,;]*<([^\s@,;<>"()]+@[^\s@,;<>"()]+)>$/;
  const address = bare.test(rest) ? rest : angled.exec(rest)?.[1];
  return address ? address.toLowerCase() : null;
}
