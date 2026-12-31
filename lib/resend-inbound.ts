import { eq } from 'drizzle-orm';
import type { LibSQLDatabase } from 'drizzle-orm/libsql';
import * as schema from '../db/schema.js';
import { feedback } from '../db/schema.js';
import { decodeReplyAddress, type ReplyRole } from './feedback-thread-address.js';
import { isAutoReply, stripOwnSignature, stripQuotedReply, htmlSignature } from './email-reply-parser.js';
import { senderProof, singleMailbox, type SenderProof } from './mailbox.js';
import { AlreadyPostedError, appendAdminReply, FeedbackReplyValidationError, recordInboundReply, type ReplySender } from './feedback.js';
import type { NoticeThread } from './feedback-answer.js';

type DB = LibSQLDatabase<typeof schema>;

// Our internal, provider-agnostic shape. The adapter below maps Resend's
// payload into this; the pipeline only ever sees this.
export type ParsedInboundEmail = {
  toAddresses: string[];
  fromAddress: string;
  text: string;
  headers: Record<string, string>;
  messageId: string;
  /** What the mail server could prove about `fromAddress`, which on its own is only text. */
  senderProof: SenderProof;
  /** The sender's signature as their mail client marked it in the HTML copy. */
  signature?: string | null;
};

/** `role` and `emailStatus` are set for the owner's own answers only. */
export type InboundResult = { status: 'recorded' | 'ignored'; reason?: string; role?: 'admin'; emailStatus?: string | null };

/** What the owner's notice needs about a reply: whose it is, in which thread, and whether an answer would be emailed. */
export type InboundReply = NoticeThread & { fromEmail: string; excerpt: string };

/** Who may answer as the owner, and how the author then hears of it. */
export type OwnerReplies = { is: (email: string) => boolean; send: ReplySender };

const EXCERPT_MAX = 280;

/** Fully tested core: decode → verify sender → parse → record → notify. Every
 *  rejection is a quiet { status: 'ignored' }, never a throw: the shared
 *  crystalprism.io inbox delivers every app's mail to every app. */
export async function processInboundEmail(
  db: DB,
  email: ParsedInboundEmail,
  secret: string,
  onRecorded: (info: InboundReply) => Promise<void>,
  owner?: OwnerReplies,
): Promise<InboundResult> {
  let feedbackId: string | null = null, role: ReplyRole = 'user';
  for (const addr of email.toAddresses) {
    const decoded = decodeReplyAddress(addr, secret);
    if (decoded.ok) { feedbackId = decoded.feedbackId; role = decoded.role; break; }
  }
  if (!feedbackId) return { status: 'ignored', reason: 'no matching address' };

  if (isAutoReply(email.headers)) return { status: 'ignored', reason: 'auto-reply' };

  const [row] = await db.select().from(feedback).where(eq(feedback.id, feedbackId)).limit(1);
  if (!row) return { status: 'ignored', reason: 'feedback not found', ...(role === 'admin' && { role }) };
  if (role === 'admin') return postOwnerAnswer(db, email, row, owner);

  // A reply address is a bearer token: it rides in the notification mail and in
  // every forward of it. Its HMAC proves which thread the mail is for, never who
  // sent it, so only the thread's own author may add to it. Unlike the quiet
  // exits above this is logged: it is an attempt, or a real reply sent from an
  // address the author never filed under.
  const from = singleMailbox(email.fromAddress);
  if (!from || from !== singleMailbox(row.userEmail)) {
    console.warn(`[inbound] a reply to feedback ${feedbackId} was dropped: its sender does not own the thread`);
    return { status: 'ignored', reason: 'sender mismatch' };
  }

  // The From is the author's, but a From is only text, so it counts only when the mail server proved it.
  if (!email.senderProof.proven) {
    console.warn(`[inbound] a reply to feedback ${feedbackId} was refused: its From is not proven (${email.senderProof.verdicts})`);
    return { status: 'ignored', reason: 'sender not proven' };
  }

  const body = stripQuotedReply(email.text);
  if (!body) return { status: 'ignored', reason: 'empty body' };

  const { recorded } = await recordInboundReply(db, { feedbackId, body, sourceMessageId: email.messageId });
  if (!recorded) return { status: 'ignored', reason: 'duplicate' };

  const excerpt = body.length > EXCERPT_MAX ? `${body.slice(0, EXCERPT_MAX)}…` : body;
  await onRecorded({ feedbackId, notify: row.notify, fromEmail: from, excerpt });
  return { status: 'recorded' };
}

/** The owner's answer to a notice, posted and emailed on as one written on the admin page is. The address proves only that
 *  the mail is for the owner's side of this thread, so it counts only when it comes, proven, from the owner. Every refusal
 *  but a repeat carries `role`, and the route reports it. */
async function postOwnerAnswer(db: DB, email: ParsedInboundEmail, row: typeof feedback.$inferSelect, owner?: OwnerReplies): Promise<InboundResult> {
  const refused = (reason: string): InboundResult => {
    console.warn(`[inbound] the owner's answer to feedback ${row.id} was not posted: ${reason}`);
    return { status: 'ignored', reason, role: 'admin' };
  };
  const from = singleMailbox(email.fromAddress);
  if (!from || !owner?.is(from)) return refused('sender mismatch');
  if (!email.senderProof.proven) return refused('sender not proven');
  const body = stripOwnSignature(stripQuotedReply(email.text), from, email.signature);
  if (!body) return refused('empty body');
  try {
    const { emailStatus } = await appendAdminReply(db, owner.send, { feedback: row, body, sourceMessageId: email.messageId });
    return { status: 'recorded', role: 'admin', emailStatus };
  } catch (err) {
    if (err instanceof AlreadyPostedError) return { status: 'ignored', reason: 'duplicate' };
    if (err instanceof FeedbackReplyValidationError) return refused(err.message);
    throw err;
  }
}

// ─── Resend adapter ──────────────────────────────────────────────────────────
// Ported from giftme, which verified it against the installed `resend` SDK's
// types. The `email.received` webhook payload carries metadata only — id is
// `email_id`, not `id` — and no headers or body. The parsed text body and
// headers come from `resend.emails.receiving.get(email_id)`. Keep this
// mapping, not the pipeline, as the only thing that changes if Resend's shape
// changes.
export type ReceivedEmailData = {
  email_id: string;
  from?: string;
  to?: string[];
  received_for?: string[];
  message_id?: string;
};

export async function fetchInboundEmail(data: ReceivedEmailData): Promise<ParsedInboundEmail> {
  const { Resend } = await import('resend');
  const resend = new Resend(process.env.RESEND_API_KEY);
  const { data: full, error } = await resend.emails.receiving.get(data.email_id);

  if (error || !full) {
    throw new Error(`Failed to fetch inbound email ${data.email_id}: ${error?.message || 'email not found'}`);
  }

  const toAddresses = [...(data.to ?? []), ...(data.received_for ?? [])];
  return {
    toAddresses,
    fromAddress: full.from ?? data.from ?? '',
    text: full.text ?? '',
    headers: full.headers ?? {},
    signature: htmlSignature(full.html ?? ''),
    senderProof: senderProof(full),
    messageId: data.message_id ?? data.email_id,
  };
}
