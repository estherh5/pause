import { describe, expect, it } from 'vitest';
import { singleMailbox } from './mailbox.js';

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
