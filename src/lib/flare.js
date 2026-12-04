// PORTED from flare/reporters/next/lib/flare.ts, by way of the Vite port in
// methods/src/lib/flare.ts — see the canonical file for the full rationale.
// Two ports deep, and both steps are real: methods drops the Node-vs-browser
// dual context because a Vite SPA has no server runtime, and this drops the
// type layer because pause is JavaScript (src/index.jsx, vite.config.js, no
// tsconfig.json). The exported names, the gate, and the wire format are
// identical to methods' — only the annotations are gone. Do not "restore" the
// types: this file has no compiler behind it.
//
// Every env read is Vite's own `import.meta.env.VITE_*` (Vite only inlines
// names under that exact prefix at build time — never a computed or aliased
// access), and the production gate is Vite's own `import.meta.env.PROD`.
//
// pause moved to Vercel on 2026-10; the release variable is methods' own.
const ENDPOINT = import.meta.env.VITE_FLARE_URL;
const KEY = import.meta.env.VITE_FLARE_KEY;
const RELEASE = import.meta.env.VITE_VERCEL_GIT_COMMIT_SHA ?? null;

const TIMEOUT_MS = 2_000;
const MAX_CONTEXT_CHARS = 8_000;

/**
 * Three independent reasons to do nothing, checked on every call rather than
 * once at import: a missing key, a missing endpoint, or a non-production
 * build. Local dev would otherwise flood the queue with noise the auto-fix
 * runner would then try to fix.
 */
export function flareEnabled() {
  return Boolean(ENDPOINT) && Boolean(KEY) && import.meta.env.PROD === true;
}

/**
 * `context` is the one free-form field, so it is bounded by SERIALIZED length.
 * Over the limit it is dropped and replaced with a marker rather than truncated:
 * a clipped JSON string is unparseable, so a truncated context would be strictly
 * worse than none, and the marker lets triage say "something was discarded"
 * instead of implying the reporter sent nothing.
 */
export function boundContext(context) {
  if (!context || Object.keys(context).length === 0) return null;
  let serialized;
  try {
    serialized = JSON.stringify(context);
  } catch {
    return { _flareDiscarded: 'context was not serializable' };
  }
  if (typeof serialized !== 'string') return { _flareDiscarded: 'context was not serializable' };
  if (serialized.length > MAX_CONTEXT_CHARS) {
    return { _flareDiscarded: `context was ${serialized.length} chars, over the ${MAX_CONTEXT_CHARS} limit` };
  }
  return context;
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

export function cutAddressQueries(text) {
  return text
    .split('\n')
    .map((line) => {
      const isFrame = FRAME_LINE.test(line);
      return line.replace(ADDRESS, (match, address, _open, query) => {
        if (!query || query.length === 1 || REACT_LABEL.test(query)) return match;
        const end = /(:\d{1,9}:\d{1,9})?([)\]},.;:!]{0,4})$/.exec(query);
        return address + ((isFrame && end?.[1]) || '') + (end?.[2] ?? '');
      });
    })
    .join('\n');
}

/**
 * The diagnosis an error carries on itself: a plain-object `params` and up to
 * three links of its `cause` chain (name and message only, never a cause's
 * stack). Ported from flare/reporters/next/lib/flare.ts#errorDetail, which has
 * the full rationale. Both keys are `_`-prefixed so they cannot collide with a
 * caller's context, and the result still passes through `boundContext`.
 */
export function errorDetail(error) {
  const detail = {};

  const params = error.params;
  // A plain object only. An array or a scalar `params` is somebody else's field
  // by that name, not a diagnostic payload.
  if (params !== null && typeof params === 'object' && !Array.isArray(params)) {
    detail._params = params;
  }

  const chain = [];
  const seen = new Set();
  let cause = error.cause;
  while (cause instanceof Error && chain.length < 3 && !seen.has(cause)) {
    seen.add(cause);
    chain.push({ name: cause.name || 'Error', message: cutAddressQueries(cause.message || '') });
    cause = cause.cause;
  }
  if (chain.length > 0) detail._cause = chain;

  return detail;
}

/**
 * THE TAB THIS ERROR HAPPENED IN. Minted once per tab as `flare_sid` in
 * sessionStorage (same key as the Next reporter's FlareClient) so every error
 * from one visit groups together. Ports send the id only: no cookies, no
 * userRef. Never throws: Safari's private mode, a sandboxed iframe or blocked
 * storage all throw on touch, and an exception here would replace the app's
 * real error. On any failure the field is simply omitted (null).
 */
export function readSessionId() {
  try {
    const store = window.sessionStorage;
    let sid = store.getItem('flare_sid');
    if (!sid) {
      sid = crypto.randomUUID();
      store.setItem('flare_sid', sid);
    }
    return sid;
  } catch {
    return null;
  }
}

export function buildPayload(err, context = {}) {
  const { kind, url, ...rest } = context;
  const error = err instanceof Error ? err : new Error(typeof err === 'string' ? err : 'Unknown error');
  return {
    kind: typeof kind === 'string' ? kind : 'server',
    name: error.name || 'Error',
    message: cutAddressQueries(error.message || '') || 'Unknown error',
    stack: typeof error.stack === 'string' ? cutAddressQueries(error.stack) : null,
    url: typeof url === 'string' ? url : null,
    release: RELEASE,
    environment: 'production',
    occurredAt: Date.now(),
    context: boundContext({ ...rest, ...errorDetail(error) }),
    sessionId: readSessionId(),
  };
}

async function send(body) {
  if (!flareEnabled()) return;
  try {
    await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-flare-key': KEY },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
      keepalive: true,
    });
  } catch {
    // Swallowed on purpose. A monitoring library that breaks the app it
    // monitors is worse than no monitoring at all.
  }
}

export async function reportError(err, context = {}) {
  try {
    await send(buildPayload(err, context));
  } catch {
    // Unreachable in practice; present so no caller can ever receive a throw.
  }
}

export async function reportSoft(message, context = {}) {
  try {
    await send(buildPayload(new Error(message), { kind: 'soft', ...context }));
  } catch {
    // As above.
  }
}
