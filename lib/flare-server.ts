import type { VercelRequest, VercelResponse } from './vercel.js';

// Server half of flare for Vercel functions: a port of
// flare/reporters/node/flare-report.mjs's transport, same wire format, same
// three no-op gates (key, endpoint, production). Never throws.
const TIMEOUT_MS = 2_000;

/** Drizzle's query errors embed the bound params ("Failed query: ...\nparams: a@b.com"),
 *  which are people's emails and plan names. Keep the query text, drop the params line;
 *  on a stack, cut only up to the first frame so the frames survive. Same as flare's template. */
function dropQueryParams(text: string): string {
  const start = text.indexOf('\nparams:');
  if (start === -1) return text;
  // An empty params line loses only its label, so a cause appended after it
  // (`params: : SERVER_ERROR: ...`) survives. With values, cut to the frames.
  const rest = text.slice(start + '\nparams:'.length);
  const empty = /^ ?(?=$|\n|: )/.exec(rest);
  if (empty) return text.slice(0, start) + dropQueryParams(rest.slice(empty[0].length));
  const frames = text.indexOf('\n    at ', start);
  return text.slice(0, start) + (frames === -1 ? '' : text.slice(frames));
}

/**
 * Same rule as flare/reporters/next/lib/flare.ts#cutAddressQueries, which has
 * the full rationale: an address in a message or a stack loses its query and
 * fragment, and a stack frame keeps its `:line:column`. Ingest cuts them again.
 */
const ADDRESS =
  /((['`]?)(?:[a-zA-Z][\w+.-]{0,30}(?=:\/\/))?(?::\/\/[^\s?#"]*|\/[\w.~%@:&=,+/-]*))((?:[?#](?:[^\s"]|"(?![\s,}\])]|$))*(?=\2(?:[\s"',}\])]|$)))|[?#](?:[^\s"]|"(?![\s,}\])]|$))*)?/g;
// V8's `at ...`, Safari's and Firefox's `fn@https://...`, and a bare location.
const FRAME_LINE = /^\s*at\s|@[a-zA-Z][\w+.-]{0,30}:\/\/|^\s*\S+$/;
// React's fixed labels for which kind of hydration mismatch #418 was, never page data.
const REACT_LABEL = /^\?args\[\]=(?:text|HTML)&args\[\]=$/;

function cutAddressQueries(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      const isFrame = FRAME_LINE.test(line);
      return line.replace(ADDRESS, (match: string, address: string, _open: string, query?: string) => {
        if (!query || query.length === 1 || REACT_LABEL.test(query)) return match;
        const end = /(:\d{1,9}:\d{1,9})?([)\]},.;:!]{0,4})$/.exec(query);
        return address + ((isFrame && end?.[1]) || '') + (end?.[2] ?? '');
      });
    })
    .join('\n');
}

export function sanitizeForFlare(text: string): string {
  return cutAddressQueries(dropQueryParams(text));
}

export function flareServerEnabled(): boolean {
  return Boolean(process.env.FLARE_URL) && Boolean(process.env.FLARE_KEY) && process.env.VERCEL_ENV === 'production';
}

export async function reportServerError(err: unknown, path: string): Promise<void> {
  if (!flareServerEnabled()) return;
  try {
    const e = err instanceof Error ? err : new Error(String(err));
    await fetch(process.env.FLARE_URL as string, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-flare-key': process.env.FLARE_KEY as string },
      body: JSON.stringify({
        events: [{
          kind: 'server', name: e.name || 'Error', message: sanitizeForFlare(e.message) || 'Unknown error', stack: e.stack ? sanitizeForFlare(e.stack) : null,
          url: path, release: process.env.VERCEL_GIT_COMMIT_SHA ?? null, environment: 'production',
          occurredAt: Date.now(), context: null,
        }],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    // Reporting must never break the response.
  }
}

type Handler = (req: VercelRequest, res: VercelResponse) => unknown;

export function withFlare(handler: Handler): Handler {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      await reportServerError(err, (req.url ?? '').split('?')[0]);
      if (!(res as unknown as { headersSent: boolean }).headersSent) res.status(500).json({ error: 'server-error' });
    }
  };
}
