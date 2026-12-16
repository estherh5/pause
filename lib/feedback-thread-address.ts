// Encodes a per-feedback reply address and verifies replies to it. Pure —
// no DB or Resend — so it can be unit-tested in isolation. The HMAC is the
// security gate: an inbound reply is only trusted if its address carries a
// signature we could have produced for that exact feedback id.
import { createHmac, timingSafeEqual } from "node:crypto";

// Identifies which crystalprism app a reply belongs to. All apps share the
// crystalprism.io inbox; this prefix disambiguates. pause = "a" (the taken
// list is in ~/Developer/DESIGN.md, "Inbound replies close the loop").
export const APP_PREFIX = "a";
const SIG_LEN = 16; // hex chars of the truncated HMAC-SHA256

/** Whose answers an address takes. Each thread has one address per role: the author's goes out with the owner's reply, the
 *  owner's with a notice. The From cannot tell them apart, because the owner can be a thread's author too. */
export type ReplyRole = "admin" | "user";

// The role is in what is signed, not in the address: the part before the @ is at mail's limit of 64 characters. An id
// never holds a dot (the decoder splits on it), so "admin.<id>" cannot be some other thread's id.
export function signFeedbackId(feedbackId: string, secret: string, role: ReplyRole = "user"): string {
  const subject = role === "admin" ? `${APP_PREFIX}.admin.${feedbackId}` : `${APP_PREFIX}.${feedbackId}`;
  return createHmac("sha256", secret).update(subject).digest("hex").slice(0, SIG_LEN);
}

/** Full reply address, e.g. `reply+a.<uuid>.<sig>@crystalprism.io`. */
export function encodeReplyAddress(feedbackId: string, secret: string, domain: string, role: ReplyRole = "user"): string {
  return `reply+${APP_PREFIX}.${feedbackId}.${signFeedbackId(feedbackId, secret, role)}@${domain}`;
}

export type DecodedReply = { ok: true; feedbackId: string; role: ReplyRole } | { ok: false; reason: string };

export function decodeReplyAddress(address: string, secret: string): DecodedReply {
  const local = address.split("@")[0]?.trim().toLowerCase();
  if (!local) return { ok: false, reason: "no local part" };
  const body = local.startsWith("reply+") ? local.slice("reply+".length) : local;
  const parts = body.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed" };
  const [prefix, feedbackId, sig] = parts;
  if (prefix !== APP_PREFIX) return { ok: false, reason: "wrong app" };
  const a = Buffer.from(sig);
  for (const role of ["user", "admin"] as const) {
    const b = Buffer.from(signFeedbackId(feedbackId, secret, role));
    if (a.length === b.length && timingSafeEqual(a, b)) return { ok: true, feedbackId, role };
  }
  return { ok: false, reason: "bad signature" };
}
