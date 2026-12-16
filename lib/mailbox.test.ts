import { describe, expect, it } from 'vitest';
import { senderProof, singleMailbox } from './mailbox.js';

describe("singleMailbox", () => {
  it.each([
    ["ann@example.com", "ann@example.com"],
    ["Ann@Example.COM", "ann@example.com"],
    ["Ann <Ann@Example.com>", "ann@example.com"],
    ["  <ann@example.com> ", "ann@example.com"],
    ['"Lee, Ann" <ann@example.com>', "ann@example.com"],
    ['"Ann \\" <x@y.com>" <ann@example.com>', "ann@example.com"],
    ["Ann (work) <ann@example.com>", "ann@example.com"],
    ["ann@example.com (Ann)", "ann@example.com"],
  ])("reads %s", (header, want) => expect(singleMailbox(header)).toBe(want));
  it.each([
    ["the forgery: a quoted name that holds the address", '"Ann <ann@example.com>" <evil@x.com>', "evil@x.com"],
    ["the same without quotes", "Ann <ann@example.com> <evil@x.com>", null],
    ["an escaped quote inside the name", '"Ann \\"<ann@example.com>" <evil@x.com>', "evil@x.com"],
    ["a comment holding the address", "(ann@example.com) <evil@x.com>", "evil@x.com"],
    ["two addresses", "ann@example.com, bob@example.com", null],
    ["two bracketed addresses", "Ann <ann@example.com>, Bob <bob@example.com>", null],
    ["a semicolon list", "ann@example.com; bob@example.com", null],
    ["an unterminated quote", '"Ann <ann@example.com>', null],
    ["nothing", "", null],
    ["no address", "Ann", null],
    ["a quoted local part", '"a@b"@x.com', null],
  ])("%s", (_n, header, want) => expect(singleMailbox(header)).toBe(want));
});

describe("a header that is not text", () => {
  it.each([[null], [undefined], [7], [{ a: 1 }], [["a@b.co"]]])("is no mailbox: %j", (v) => expect(singleMailbox(v as never)).toBeNull());
});

describe('senderProof', () => {
  const read = (authentication: unknown) => senderProof({ from: 'ann@gmail.com', authentication });
  it.each([
    ['everything passes (a real Gmail message, 2026-12-16)', { spf: 'pass', dkim: 'pass', dmarc: 'pass' }],
    ['DMARC passes on SPF alone (a real microsoft.com message)', { spf: 'pass', dkim: 'gray', dmarc: 'pass' }],
    ['DKIM could not be read but DMARC passes (a real mimecastreport.com message)', { spf: 'pass', dkim: 'processing_failed', dmarc: 'pass' }],
    ['a small domain signs its mail but has no DMARC policy', { spf: 'gray', dkim: 'pass', dmarc: 'gray' }],
  ])('is proven when %s', (_n, authentication) => expect(read(authentication).proven).toBe(true));
  it.each([
    ['a faked From at a p=none domain, with SPF passing for a domain the faker owns', { spf: 'pass', dkim: 'gray', dmarc: 'gray' }],
    ['a DMARC failure', { spf: 'pass', dkim: 'gray', dmarc: 'fail' }],
    ['checks that could not run', { spf: 'processing_failed', dkim: 'processing_failed', dmarc: 'processing_failed' }],
    ['unknown verdicts', { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' }],
    ['a verdict in another case', { spf: 'PASS', dkim: 'PASS', dmarc: 'PASS' }],
    ['verdicts that are not text', { spf: true, dkim: ['pass'], dmarc: { verdict: 'pass' } }],
    ['an empty result', {}],
    ['a null result', null],
    ['a result that is text', 'pass'],
  ])('is not proven by %s', (_n, authentication) => expect(read(authentication).proven).toBe(false));
  it.each([[undefined], [null], ['pass'], [{}], [{ dmarc: 'pass', dkim: 'pass' }]])('is not proven by an email with no result: %j', (received) =>
    expect(senderProof(received)).toEqual({ proven: false, verdicts: 'spf=missing dkim=missing dmarc=missing' }));
  it('reports the verdicts without the address', () => expect(read({ spf: 'pass', dkim: 'gray', dmarc: 'gray' }).verdicts).toBe('spf=pass dkim=gray dmarc=gray'));
});
