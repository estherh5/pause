import { Resend } from 'resend';
import { EMAIL_THEME, renderEmailShell, wrapEmailDocument } from './email-shell.js';
import { FROM } from './email.js';
import { noteToHtml } from '../src/lib/note-markdown.js';
import { REPLY_SEPARATOR } from './email-reply-parser.js';
import { answerOffer, NO_OFFER, type AnswerOffer, type NoticeThread } from './feedback-answer.js';
import { encodeReplyAddress } from './feedback-thread-address.js';
import { ownerEmail } from './admission.js';
import { errorLabel } from './error-label.js';

const APP_URL = process.env.APP_URL || 'https://pause.crystalprism.io';

/** Outcome of a single feedback-conversation email send attempt, recorded on the message row. */
export type EmailOutcome = 'sent' | 'failed' | 'skipped';

/**
 * The pre-wrap reply-body div. CRITICAL, not cosmetic — see DESIGN.md's
 * "Transactional email" section and the shell's own DARK_PROPERTY comment:
 * an element with no color and no class inherits the user-agent default,
 * which flips with the reader's OS dark-mode preference even though the
 * ground around it stays pinned to its light value inline. Pinned here the
 * same way every other element in the shell pins its color: the LIGHT
 * value inline (`color:${EMAIL_THEME.ink}`) plus the `pause-ink`/
 * `pause-hairline` classes for clients that DO honor the dark media
 * query.
 */
function replyBodyHtml(text: string): string {
  return `<div class="pause-ink pause-hairline" style="color:${EMAIL_THEME.ink};white-space:pre-wrap;border-top:2px solid ${EMAIL_THEME.hairline};padding-top:12px;margin-top:12px">${noteToHtml(text)}</div>`;
}

/** Build the "an admin replied to your feedback" email. Pure + exported for
 *  testing — no network here. */
export function buildFeedbackReplyEmail(replyBody: string): { subject: string; html: string; text: string } {
  const subject = 'Esther replied to your Pause feedback';
  // The separator sits at the TOP: a mail client quotes everything below the
  // user's own text, so lib/email-reply-parser.ts cutting at this exact
  // string is what isolates their reply (api/inbound/feedback.ts). It goes
  // BEFORE the shell, never inside its body, so a client that rebuilds a
  // plain-text quote from the HTML still meets the separator first. Explicit
  // ground + ink3 (inline and as classes): it is the one element outside the
  // shell's ground div, painting straight onto the client canvas.
  const html =
    `<p class="${EMAIL_THEME.slug}-ground ${EMAIL_THEME.slug}-ink3" style="background:${EMAIL_THEME.ground};color:${EMAIL_THEME.ink3};font-size:12px">${REPLY_SEPARATOR}</p>` +
    renderEmailShell({
      kicker: 'FEEDBACK REPLY',
      body: replyBodyHtml(replyBody),
      cta: { label: 'View it', href: APP_URL },
    });
  const text =
    `${REPLY_SEPARATOR}\n\n` +
    `Esther replied to your Pause feedback:\n\n${replyBody}\n\nReply to this email to add more.\nView it: ${APP_URL}\n`;
  return { subject, html, text };
}

/**
 * Sends the "an admin replied to your feedback" notification and REPORTS its
 * outcome (never throws) — used by appendAdminReply, which needs a real
 * sent/failed/skipped status to record on the message row. Unlike
 * sendShareInvite, an unset RESEND_API_KEY or missing `to` is reported as
 * "skipped" rather than silently swallowed.
 */
export async function sendFeedbackReplyEmail(to: string, replyBody: string, replyTo?: string): Promise<EmailOutcome> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn('[feedback] RESEND_API_KEY not set — skipping reply email');
    return 'skipped';
  }
  if (!to) return 'skipped';
  try {
    const { subject, html, text } = buildFeedbackReplyEmail(replyBody);
    const { error } = await new Resend(apiKey).emails.send({
      from: FROM,
      to,
      subject,
      text,
      html: wrapEmailDocument(html),
      replyTo: replyTo || undefined,
    });
    if (error) {
      console.error('[feedback] reply email failed:', errorLabel(error));
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    console.error('[feedback] reply email threw:', errorLabel(err));
    return 'failed';
  }
}

/**
 * Real sender for appendAdminReply: emails the feedback author about a new
 * admin reply and reports what actually happened. When FEEDBACK_REPLY_SECRET
 * is set, the mail carries a signed per-feedback Reply-To
 * (`reply+a.<feedbackId>.<hmac>@crystalprism.io`), so a plain "Reply" lands
 * back in the thread through api/inbound/feedback.ts. Unset or empty, it
 * sends without one — outbound never breaks on a missing inbound secret.
 */
export function makeFeedbackReplySender() {
  return async (feedback: { id: string; userEmail: string }, body: string): Promise<EmailOutcome> => {
    const secret = process.env.FEEDBACK_REPLY_SECRET;
    const domain = process.env.FEEDBACK_REPLY_DOMAIN || 'crystalprism.io';
    const replyTo = secret ? encodeReplyAddress(feedback.id, secret, domain) : undefined;
    return sendFeedbackReplyEmail(feedback.userEmail, body, replyTo);
  };
}

/** The owner-facing "a user replied by email" notification. Pure + exported
 *  for testing. */
export function buildInboundReplyNotification(input: { fromEmail: string; excerpt: string }, offer: AnswerOffer = NO_OFFER): {
  subject: string;
  html: string;
  text: string;
} {
  const href = `${APP_URL}/admin/feedback`;
  const subject = `↩︎ New feedback reply from ${input.fromEmail}`;
  // No heading: the kicker already names what this is.
  const html = offer.cutHtml + renderEmailShell({
    kicker: 'FEEDBACK REPLY',
    meta: `${input.fromEmail} replied`,
    body: replyBodyHtml(input.excerpt) + offer.lineHtml,
    cta: { label: 'Open feedback triage', href },
  });
  const text = `${offer.cutText}${input.fromEmail} replied to feedback:\n\n${input.excerpt}\n\n${offer.lineText}Open: ${href}\n`;
  return { subject, html, text };
}

export type NewFeedback = { type: string; message: string; userEmail: string; pageUrl: string | null };

/** The page the feedback is about, when it is one of Pause's own. The address comes from the sender's browser, so anything
 *  else is left out of the mail. */
function ownPage(pageUrl: string | null): URL | null {
  const url = pageUrl && URL.canParse(pageUrl) ? new URL(pageUrl) : null;
  return url?.origin === new URL(APP_URL).origin ? url : null;
}

/** The owner-facing "someone sent feedback" notice. Pure + exported for testing. */
export function buildNewFeedbackNotice(input: NewFeedback, offer: AnswerOffer = NO_OFFER): {
  subject: string;
  html: string;
  text: string;
} {
  const href = `${APP_URL}/admin/feedback`;
  const type = input.type.charAt(0).toUpperCase() + input.type.slice(1);
  const page = ownPage(input.pageUrl);
  const html = offer.cutHtml + renderEmailShell({
    kicker: `FEEDBACK · ${type.toUpperCase()}`,
    meta: `From ${input.userEmail}`,
    metaLink: page ? { label: `${page.pathname}${page.search}`, href: page.href } : undefined,
    body: replyBodyHtml(input.message) + offer.lineHtml,
    cta: { label: 'Open feedback triage', href },
  });
  const text =
    `${offer.cutText}${type} from ${input.userEmail}\n${page ? `Page: ${page.href}\n` : ''}` +
    `\n${input.message}\n\n${offer.lineText}Open feedback triage: ${href}\n`;
  return { subject: `[Pause] ${type} from ${input.userEmail}`, html, text };
}

/** Emails the owner (OWNER_EMAIL) a notice they can answer by replying. Best-effort: logs and returns, never throws, because
 *  what it is about is already saved. */
async function notifyOwner(what: string, thread: NoticeThread, author: string, build: (offer: AnswerOffer) => { subject: string; html: string; text: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) {
    console.warn(`[feedback] RESEND_API_KEY not set — skipping ${what} notification`);
    return;
  }
  try {
    const offer = answerOffer(thread, author);
    const { subject, html, text } = build(offer);
    const { error } = await new Resend(apiKey).emails.send({
      from: FROM,
      to: ownerEmail(),
      subject,
      text,
      html: wrapEmailDocument(html),
      replyTo: offer.replyTo,
    });
    if (error) console.error(`[feedback] ${what} notification failed:`, errorLabel(error));
  } catch (err) {
    console.error(`[feedback] ${what} notification threw:`, errorLabel(err));
  }
}

/** Tells the owner that someone sent feedback. */
export const sendNewFeedbackNotice = (input: NoticeThread & NewFeedback): Promise<void> =>
  notifyOwner('new-feedback', input, input.userEmail, (offer) => buildNewFeedbackNotice(input, offer));

/** Tells the owner that a user replied by email. */
export const sendInboundReplyNotification = (input: NoticeThread & { fromEmail: string; excerpt: string }): Promise<void> =>
  notifyOwner('inbound-reply', input, input.fromEmail, (offer) => buildInboundReplyNotification(input, offer));
