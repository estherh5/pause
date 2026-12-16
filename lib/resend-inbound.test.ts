import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeMigratedDb } from '../test/db-from-migrations.js';
import { feedback, feedbackMessages } from '../db/schema.js';
import { encodeReplyAddress, signFeedbackId } from './feedback-thread-address.js';
import { REPLY_SEPARATOR } from './email-reply-parser.js';
import { senderProof } from './mailbox.js';
import { fetchInboundEmail, processInboundEmail, type ParsedInboundEmail } from './resend-inbound.js';

const SECRET = 'secret';
let db: Awaited<ReturnType<typeof makeMigratedDb>>;

beforeEach(async () => {
  db = await makeMigratedDb();
  await db.insert(feedback).values({
    id: 'f1', userEmail: 'u@x.com', type: 'bug', message: 'm',
    status: 'addressed', notify: true, createdAt: '2026-01-01T00:00:00.000Z',
  });
});

function email(over: Partial<ParsedInboundEmail>): ParsedInboundEmail {
  return {
    toAddresses: [encodeReplyAddress('f1', SECRET, 'crystalprism.io')],
    fromAddress: 'u@x.com',
    text: `still broken\n\n${REPLY_SEPARATOR}\n> old`,
    headers: {},
    messageId: 'm-1',
    senderProof: { proven: true, verdicts: 'test' },
    ...over,
  };
}

const thread = () => db.select().from(feedbackMessages);

describe('processInboundEmail', () => {
  it('records a valid reply as user/email, reopens feedback to new, and notifies once', async () => {
    const notify = vi.fn().mockResolvedValue(undefined);
    const res = await processInboundEmail(db, email({}), SECRET, notify);
    expect(res.status).toBe('recorded');
    expect(notify).toHaveBeenCalledWith({ fromEmail: 'u@x.com', excerpt: 'still broken' });
    expect((await thread()).at(-1)).toMatchObject({
      author: 'user', channel: 'email', body: 'still broken', sourceMessageId: 'm-1',
    });
    expect((await db.select().from(feedback))[0].status).toBe('new');
  });

  it('ignores an address whose HMAC does not match (right prefix, forged signature)', async () => {
    const notify = vi.fn();
    const res = await processInboundEmail(
      db, email({ toAddresses: ['reply+a.f1.deadbeefdeadbeef@crystalprism.io'] }), SECRET, notify,
    );
    expect(res).toEqual({ status: 'ignored', reason: 'no matching address' });
    expect(await thread()).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it("ignores another app's mail: foreign prefix x with an otherwise valid signature", async () => {
    // Discriminating case: the signature is one pause could have produced for
    // f1 — only the prefix says it is not pause's.
    const res = await processInboundEmail(
      db, email({ toAddresses: [`reply+x.f1.${signFeedbackId('f1', SECRET)}@crystalprism.io`] }), SECRET, vi.fn(),
    );
    expect(res).toEqual({ status: 'ignored', reason: 'no matching address' });
    expect(await thread()).toHaveLength(0);
  });

  it('ignores an auto-reply', async () => {
    const res = await processInboundEmail(db, email({ headers: { 'Auto-Submitted': 'auto-replied' } }), SECRET, vi.fn());
    expect(res).toEqual({ status: 'ignored', reason: 'auto-reply' });
  });

  it('ignores an empty body after stripping the quoted history', async () => {
    const res = await processInboundEmail(db, email({ text: `${REPLY_SEPARATOR}\n> only quotes` }), SECRET, vi.fn());
    expect(res).toEqual({ status: 'ignored', reason: 'empty body' });
  });

  it('ignores a validly signed feedback id that does not exist', async () => {
    const res = await processInboundEmail(
      db, email({ toAddresses: [encodeReplyAddress('nope', SECRET, 'crystalprism.io')] }), SECRET, vi.fn(),
    );
    expect(res).toEqual({ status: 'ignored', reason: 'feedback not found' });
  });

  it('is a no-op on a repeated delivery of the same messageId (one row, one notification)', async () => {
    const notify = vi.fn().mockResolvedValue(undefined);
    await processInboundEmail(db, email({}), SECRET, notify);
    const again = await processInboundEmail(db, email({}), SECRET, notify);
    expect(again).toEqual({ status: 'ignored', reason: 'duplicate' });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await thread()).toHaveLength(1);
  });

  // The reply address travels in every forward of the mail, so its signature
  // says which thread this is, never who wrote. Only the thread's author may add to it.
  it.each([
    ['someone else', 'someone-else@x.com'],
    ["a display name that holds the author's address", '"U <u@x.com>" <evil@x.com>'],
    ['two senders at once', 'u@x.com, evil@x.com'],
    ['no sender at all', ''],
  ])('refuses a reply from %s, leaving the thread untouched', async (_who, fromAddress) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const notify = vi.fn();
    const res = await processInboundEmail(db, email({ fromAddress }), SECRET, notify);
    expect(res).toEqual({ status: 'ignored', reason: 'sender mismatch' });
    expect(await thread()).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
    // A recorded reply reopens the thread to 'new', so 'addressed' proves none was.
    expect((await db.select().from(feedback))[0].status).toBe('addressed');
    warn.mockRestore();
  });

  it('accepts the author under a display name and a different case, and names the address it checked', async () => {
    const notify = vi.fn().mockResolvedValue(undefined);
    const res = await processInboundEmail(db, email({ fromAddress: 'U Name <U@X.com>' }), SECRET, notify);
    expect(res).toEqual({ status: 'recorded' });
    expect(notify).toHaveBeenCalledWith({ fromEmail: 'u@x.com', excerpt: 'still broken' });
  });
});

describe('a From the mail server could not prove', () => {
  it.each([
    ['a faked address at a p=none domain such as gmail.com', { spf: 'pass', dkim: 'gray', dmarc: 'gray' }],
    ['a DMARC failure', { spf: 'fail', dkim: 'fail', dmarc: 'fail' }],
    ['mail with no result at all', undefined],
  ])('refuses %s, though it names the thread author', async (_what, authentication) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const before = (await thread()).length;
    const notify = vi.fn(async () => {});

    const result = await processInboundEmail(
      db, email({ messageId: 'unproven-1', senderProof: senderProof({ authentication }) }), SECRET, notify,
    );

    expect(result).toEqual({ status: 'ignored', reason: 'sender not proven' });
    expect(notify).not.toHaveBeenCalled();
    expect((await thread()).length).toBe(before);
    warn.mockRestore();
  });

  it('reads the verdicts off the email Resend returns', async () => {
    let authentication: unknown = { spf: 'pass', dkim: 'pass', dmarc: 'pass' };
    const get = async () => ({ data: { from: 'a@b.c', to: [], text: 'hi', headers: {}, created_at: '2026-12-16T00:00:00Z', authentication }, error: null });
    vi.doMock('resend', () => ({ Resend: class { emails = { receiving: { get } }; } }));
    expect((await fetchInboundEmail({ email_id: 'e1' })).senderProof).toEqual({ proven: true, verdicts: 'spf=pass dkim=pass dmarc=pass' });
    authentication = undefined;
    expect((await fetchInboundEmail({ email_id: 'e1' })).senderProof.proven).toBe(false);
    vi.doUnmock('resend');
  });
});
