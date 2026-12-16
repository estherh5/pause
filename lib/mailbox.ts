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

/** What the receiving mail server could prove about a From address; `verdicts` is for logs, and holds no address. */
export type SenderProof = { proven: boolean; verdicts: string };

/** Whether the mail really came from the domain in its From. A From is only text: anyone can send mail as
 *  ann@example.com from any server. Takes the email as Resend returns it and reads its `authentication` object, which
 *  their mail server sets and the SDK types (6.45) leave out. Only `dmarc` or `dkim` at `pass` is proof, because both
 *  are tied to the From domain. `spf` is not: it passes for the sender's own envelope domain. Nor is `gray`, which is
 *  what Resend documents for a faked From at a domain whose DMARC policy is `p=none`, gmail.com among them. Anything
 *  missing or unreadable is unproven. */
export function senderProof(received: unknown): SenderProof {
  const part = (v: unknown, key: string): unknown => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined);
  const [spf, dkim, dmarc] = ['spf', 'dkim', 'dmarc'].map((key) => {
    const verdict = part(part(received, 'authentication'), key);
    return typeof verdict === 'string' ? verdict : 'missing';
  });
  return { proven: dmarc === 'pass' || dkim === 'pass', verdicts: `spf=${spf} dkim=${dkim} dmarc=${dmarc}` };
}
