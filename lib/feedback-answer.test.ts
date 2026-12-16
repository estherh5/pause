import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

import { sendInboundReplyNotification, sendNewFeedbackNotice } from "./feedback-email.js";
import { REPLY_SEPARATOR } from "./email-reply-parser.js";
import { decodeReplyAddress } from "./feedback-thread-address.js";

const SECRET = "test-reply-secret";
const ASKED = "Reply to this email to answer. Your answer is also emailed to ann@example.com.";
const DID_NOT = "Reply to this email to answer. ann@example.com didn’t ask for email, so your answer shows only in the app.";
const reply = (notify: boolean) => sendInboundReplyNotification({ feedbackId: "t1", notify, fromEmail: "ann@example.com", excerpt: "It broke" });
const filed = (notify: boolean, pageUrl: string | null = "https://pause.crystalprism.io/stats") =>
  sendNewFeedbackNotice({ feedbackId: "t1", notify, type: "bug", userEmail: "ann@example.com", message: "It broke", pageUrl });

beforeEach(() => {
  send.mockReset().mockResolvedValue({ error: null });
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("OWNER_EMAIL", "boss@example.com");
  vi.stubEnv("FEEDBACK_REPLY_SECRET", SECRET);
});
afterEach(() => vi.unstubAllEnvs());

it("both notices can be answered: the owner's address, the cut line first, and what an answer does", async () => {
  await reply(true); await reply(false); await filed(true); await filed(false);
  expect(send).toHaveBeenCalledTimes(4);
  for (const [i, [mail]] of send.mock.calls.entries()) {
    expect(mail.to).toBe("boss@example.com");
    // Never the author's own address, and never the author's address for this thread: both would take the answer elsewhere.
    expect(decodeReplyAddress(mail.replyTo, SECRET)).toEqual({ ok: true, feedbackId: "t1", role: "admin" });
    expect(mail.text.startsWith(REPLY_SEPARATOR)).toBe(true);
    expect(mail.html.indexOf(REPLY_SEPARATOR)).toBeGreaterThan(-1);
    expect(mail.html.indexOf(REPLY_SEPARATOR)).toBeLessThan(mail.html.indexOf("It broke"));
    for (const part of [mail.html, mail.text]) {
      expect(part).toContain(i % 2 === 0 ? ASKED : DID_NOT);
      expect(part).not.toContain(i % 2 === 0 ? DID_NOT : ASKED);
    }
  }
});

it("without a reply secret a notice offers nothing and sets no address", async () => {
  vi.stubEnv("FEEDBACK_REPLY_SECRET", "");
  await reply(true); await filed(true);
  expect(send).toHaveBeenCalledTimes(2);
  for (const [mail] of send.mock.calls) {
    expect(mail.replyTo).toBeUndefined();
    for (const part of [mail.html, mail.text]) { expect(part).not.toContain("Reply to this email"); expect(part).not.toContain(REPLY_SEPARATOR); }
  }
});

it("new feedback names its type, its author and the page, and escapes what was typed", async () => {
  await sendNewFeedbackNotice({ feedbackId: "t1", notify: true, type: "idea", userEmail: "ann@example.com", message: "A <b>dark</b> mode", pageUrl: "https://pause.crystalprism.io/?plan=7" });
  const [mail] = send.mock.calls[0];
  expect(mail.subject).toBe("[Pause] Idea from ann@example.com");
  expect(mail.html).toContain("FEEDBACK · IDEA");
  expect(mail.html).toContain('<a href="https://pause.crystalprism.io/?plan=7"');
  expect(mail.html).toContain(">/?plan=7</a>");
  expect(mail.html).toContain("A &lt;b&gt;dark&lt;/b&gt; mode");
  expect(mail.html).toContain("https://pause.crystalprism.io/admin/feedback");
  expect(mail.text).toContain("Page: https://pause.crystalprism.io/?plan=7");
  expect(mail.text).toContain("A <b>dark</b> mode");
});

it("links no page that is not Pause's own: the address comes from the sender's browser", async () => {
  for (const pageUrl of [null, "javascript:alert(1)", "https://evil.example/stats", "/stats"]) await filed(true, pageUrl);
  for (const [mail] of send.mock.calls) {
    expect(mail.html).not.toMatch(/javascript:|evil\.example|\/stats/);
    expect(mail.text).not.toContain("Page:");
  }
});

it("never throws: the feedback is already saved when the notice goes out", async () => {
  send.mockResolvedValueOnce({ error: { message: "no" } }).mockRejectedValueOnce(new Error("down"));
  await filed(true); await filed(true);
  vi.stubEnv("RESEND_API_KEY", "");
  await filed(true);
  expect(send).toHaveBeenCalledTimes(2);
});
