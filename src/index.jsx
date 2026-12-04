import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { FlareBoundary } from './components/FlareBoundary.jsx';
import { cutAddressQueries } from './lib/flare.js';
import { FleetFooter } from './components/FleetFooter';
import { installStaleChunkReload } from './lib/stale-chunk-reload.js';
import './index.css';

installStaleChunkReload();

// One retry, not three with backoff: a failed load otherwise sits on its
// skeleton for 7-8s before the error and Try again appear.
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1 } } });

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <FlareBoundary>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </FlareBoundary>
  </StrictMode>,
);

createRoot(document.getElementById('footer')).render(<FleetFooter />);

// PORTED from flare/reporters/next/components/FlareClient.tsx, by way of the
// same block in methods/src/main.tsx — a genuine port, not a copy: that
// component runs its buffering inside a `useEffect` so it can register and
// tear down per mount; pause has roots that live for the whole page, so the
// same buffer/flush logic runs once here at the entry point instead, with no
// unmount to guard against.
//
// Window `error` and `unhandledrejection` fire for errors React's own boundary
// cannot catch — event handlers, timers, non-React script, and anything thrown
// by the footer root above, which is deliberately outside the boundary. So this
// and FlareBoundary are complementary, not redundant.
//
// Release reads VITE_VERCEL_GIT_COMMIT_SHA, which Vercel exposes to Vite builds under the VITE_ prefix (same as methods).
{
  const endpoint = import.meta.env.VITE_FLARE_URL;
  const key = import.meta.env.VITE_FLARE_KEY;
  if (endpoint && key && import.meta.env.PROD === true) {
    const MAX_BUFFERED = 20;
    const FLUSH_MS = 5_000;
    const release = import.meta.env.VITE_VERCEL_GIT_COMMIT_SHA ?? null;

    let buffer = [];
    let dropped = 0;

    const push = (name, message, stack) => {
      // A render loop can throw thousands of times per second. Past the cap we
      // stop buffering but keep counting, so the flush can say how many were
      // lost rather than silently under-reporting.
      if (buffer.length >= MAX_BUFFERED) {
        dropped += 1;
        return;
      }
      buffer.push({
        kind: 'client',
        name: name || 'Error',
        // A rejection's reason can be any value, so neither is sure to be a string.
        message: (typeof message === 'string' && cutAddressQueries(message)) || 'Unknown error',
        stack: typeof stack === 'string' ? cutAddressQueries(stack) : null,
        url: window.location.pathname,
        release,
        environment: 'production',
        occurredAt: Date.now(),
        context: null,
      });
    };

    const flush = (useBeacon) => {
      if (buffer.length === 0) return;
      const events = buffer;
      const lost = dropped;
      buffer = [];
      dropped = 0;
      if (lost > 0) {
        events.push({
          kind: 'client',
          name: 'FlareBufferOverflow',
          message: `${lost} further client errors on this page load were not buffered`,
          stack: null,
          url: window.location.pathname,
          release,
          environment: 'production',
          occurredAt: Date.now(),
          context: null,
        });
      }
      const body = JSON.stringify({ events });
      try {
        // sendBeacon survives the page being torn down; fetch does not. It cannot
        // set a custom header, so the key rides as a query parameter on the
        // beacon path only. It is an ingest key, not a user credential.
        if (useBeacon && typeof navigator.sendBeacon === 'function') {
          navigator.sendBeacon(
            `${endpoint}?k=${encodeURIComponent(key)}`,
            new Blob([body], { type: 'application/json' }),
          );
          return;
        }
        void fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-flare-key': key },
          body,
          signal: AbortSignal.timeout(2_000),
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Never let reporting break the page.
      }
    };

    window.addEventListener('error', (e) => push(e.error?.name ?? 'Error', e.message, e.error?.stack ?? null));
    window.addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      push(r?.name ?? 'UnhandledRejection', r?.message ?? String(r), r?.stack ?? null);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush(true);
    });
    window.setInterval(() => flush(false), FLUSH_MS);
  }
}
