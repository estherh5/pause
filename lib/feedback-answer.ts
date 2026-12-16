// Lets the owner answer a feedback notice from their own mail client. The notice carries the owner's signed address for that
// thread, so a plain Reply posts there as the owner (lib/resend-inbound.ts); this is the part of the notice that offers it.
// The same file in every Crystal Prism app. The contract: ~/Developer/docs/design/feedback.md.
import { escapeHtml } from "./email-shell.js";
import { REPLY_SEPARATOR } from "./email-reply-parser.js";
import { EMAIL_THEME as t } from "./email-shell.js";
import { encodeReplyAddress } from "./feedback-thread-address.js";

/** The thread a notice is about, and whether its author asked to be emailed. */
export type NoticeThread = { feedbackId: string; notify: boolean };

/** The address, and the pieces a notice places: the cut line before everything else, the offer under the message. */
export type AnswerOffer = { replyTo?: string; cutHtml: string; lineHtml: string; cutText: string; lineText: string };

export const NO_OFFER: AnswerOffer = { cutHtml: "", lineHtml: "", cutText: "", lineText: "" };

/** Nothing is offered without FEEDBACK_REPLY_SECRET: there would be no address to answer to. The line says whether the
 *  author will be emailed, because an answer to someone who did not ask for email waits for them in the app. */
export function answerOffer({ feedbackId, notify }: NoticeThread, author: string): AnswerOffer {
  const secret = process.env.FEEDBACK_REPLY_SECRET;
  if (!secret) return NO_OFFER;
  const reach = notify ? `Your answer is also emailed to ${author}.` : `${author} didn’t ask for email, so your answer shows only in the app.`;
  const line = `Reply to this email to answer. ${reach}`;
  return {
    replyTo: encodeReplyAddress(feedbackId, secret, process.env.FEEDBACK_REPLY_DOMAIN || "crystalprism.io", "admin"),
    cutHtml: `<p class="${t.slug}-ground ${t.slug}-ink3" style="background:${t.ground};color:${t.ink3};font-size:12px">${REPLY_SEPARATOR}</p>`,
    lineHtml: `<p class="${t.slug}-ink3" style="margin:16px 0 0;font-family:${t.body};font-size:13px;color:${t.ink3}">${escapeHtml(line)}</p>`,
    cutText: `${REPLY_SEPARATOR}\n\n`,
    lineText: `${line}\n\n`,
  };
}
