import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

import { sendInboundReplyNotification } from "./feedback-email.js";
import { REPLY_SEPARATOR } from "./email-reply-parser.js";
import { decodeReplyAddress } from "./feedback-thread-address.js";

const SECRET = "test-reply-secret";
const ASKED = "Reply to this email to answer. Your answer is also emailed to ann@example.com.";
const DID_NOT = "Reply to this email to answer. ann@example.com didn’t ask for email, so your answer shows only in the app.";
const reply = (notify: boolean) => sendInboundReplyNotification({ feedbackId: "t1", notify, fromEmail: "ann@example.com", excerpt: "It broke" });

beforeEach(() => {
  send.mockReset().mockResolvedValue({ error: null });
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("OWNER_EMAIL", "boss@example.com");
  vi.stubEnv("FEEDBACK_REPLY_SECRET", SECRET);
});
afterEach(() => vi.unstubAllEnvs());

it("the notice about a reply can be answered: the owner's address, the cut line first, and what an answer does", async () => {
  await reply(true); await reply(false);
  expect(send).toHaveBeenCalledTimes(2);
  for (const [i, [mail]] of send.mock.calls.entries()) {
    // Never the author's own address, and never the author's address for this thread: both would take the answer elsewhere.
    expect(decodeReplyAddress(mail.replyTo, SECRET)).toEqual({ ok: true, feedbackId: "t1", role: "admin" });
    expect(mail.text.startsWith(REPLY_SEPARATOR)).toBe(true);
    expect(mail.html.indexOf(REPLY_SEPARATOR)).toBeGreaterThan(-1);
    expect(mail.html.indexOf(REPLY_SEPARATOR)).toBeLessThan(mail.html.indexOf("It broke"));
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain(i === 0 ? ASKED : DID_NOT);
      expect(part).not.toContain(i === 0 ? DID_NOT : ASKED);
    }
  }
});

it("without a reply secret a notice offers nothing and sets no address", async () => {
  vi.stubEnv("FEEDBACK_REPLY_SECRET", "");
  await reply(true);
  expect(send).toHaveBeenCalledTimes(1);
  for (const [mail] of send.mock.calls) {
    expect(mail.replyTo).toBeUndefined();
    for (const part of [mail.html, mail.text]) { expect(part).not.toContain("Reply to this email"); expect(part).not.toContain(REPLY_SEPARATOR); }
  }
});
