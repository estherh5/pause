import { describe, expect, it } from "vitest";
import { htmlSignature, stripOwnSignature } from './email-reply-parser.js';

const me = "boss@example.com";
// As Gmail builds a reply: no blank line in the plain text between the answer and the signature.
const sig = '<div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature"><div dir="ltr">The Boss<div>Job Title</div><div><a href="mailto:boss@example.com">boss@example.com</a></div></div></div>';
const html = `<div dir="ltr"><div>It works!</div><div>${sig}</div><br></div><br><div class="gmail_quote">old</div>`;
const text = "It works!\nThe Boss\nJob Title\nboss@example.com <mailto:boss@example.com>";

describe("a signature marked in the HTML", () => {
  it("is all that is removed, with no blank line above it", () => {
    expect(stripOwnSignature(text, me, htmlSignature(html))).toBe("It works!");
  });
  it("leaves nothing when it is all there is", () => {
    expect(stripOwnSignature(text.slice("It works!\n".length), me, htmlSignature(sig))).toBe("");
  });
  it("is not taken from the quoted history", () => {
    expect(htmlSignature(`<div>Yes</div><div class="gmail_quote">${sig}</div>`)).toBeNull();
  });
  it("falls back to the last paragraph when the text does not match it", () => {
    expect(stripOwnSignature("Yes\n\nB.\nboss@example.com", me, htmlSignature(html))).toBe("Yes");
  });
});
