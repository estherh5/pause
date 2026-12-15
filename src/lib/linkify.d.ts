// Types for linkify.js, so the API's strict type check can follow src/lib/note-markdown.ts.
export type LinkToken =
  | { type: 'text'; value: string }
  | { type: 'link'; value: string; href: string };

export function tokenizeLinks(text: string): LinkToken[];
