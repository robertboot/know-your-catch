import React, { lazy, Suspense } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
import './index.css';
import { installChunkReloadGuard } from './chunk-reload.js';
import ErrorBoundary from './ErrorBoundary.jsx';
import { installErrorReporting } from './error-log.js';

// Web only: iOS ships a self-contained bundle (no hashed chunks to go
// stale), so the stale-deploy recovery is pointless there. On the web
// deploy it saves anyone with an open tab from a chunk 404 after a
// redeploy.
if (__KYC_WEB__) installChunkReloadGuard();
// Global handlers before the first render, so a crash during boot is
// reported too.
installErrorReporting();

/* Root picker.
     - iOS + gh-pages preview:  __KYC_WEB__ is false → always App.
       The lazy() ternary constant-folds to null and Rollup drops the
       marketing module from the iOS bundle entirely.
     - reelintel.ai web deploy: __KYC_WEB__ is true → path split.
         /                → marketing landing
         /testers         → TestersPage (tester recruiting flyer)
         /admin           → App (which routes to the admin console for
                            allow-listed emails once signed in)
         /app             → App itself, the angler-facing screens, in a
                            browser. There was no way to look at the app
                            without a TestFlight build, which made every
                            change to it a device round-trip to see.
         /reset-password  → ResetPasswordPage (Supabase parses the
                            recovery access token in the URL fragment
                            via detectSessionInUrl so the page can
                            call updateUser({ password }))
         any other path   → treat as marketing (spare a bad URL a 404) */
const MarketingLanding    = __KYC_WEB__
  ? lazy(() => import('./screens_marketing.jsx').then(m => ({ default: m.MarketingLanding })))
  : null;
const ResetPasswordPage   = __KYC_WEB__
  ? lazy(() => import('./screens_marketing.jsx').then(m => ({ default: m.ResetPasswordPage })))
  : null;
// /testers — private recruiting page handed out directly (not linked
// from the site nav) while the app is live but unmarketed.
const TestersPage         = __KYC_WEB__
  ? lazy(() => import('./screens_marketing.jsx').then(m => ({ default: m.TestersPage })))
  : null;
// Vercel Web Analytics — web deploy only. Lazy + __KYC_WEB__ gated so
// Rollup drops it from the iOS bundle (it only reports on Vercel anyway).
const Analytics           = __KYC_WEB__
  ? lazy(() => import('@vercel/analytics/react').then(m => ({ default: m.Analytics })))
  : null;

function pickRoot() {
  if (!__KYC_WEB__ || !MarketingLanding) return <App />;
  const path = window.location.pathname.replace(/\/+$/, '') || '/';
  // A beta or plan link sent to the front page belongs to the app, not
  // the marketing page (Rob opened ?plan&beta=trip at / on 2026-12-04
  // and got the landing page).
  if (path === '/' && /(^|[?&])(beta|plan)(=|&|$)/.test(window.location.search)) {
    window.location.replace(`/app${window.location.search}`);
    return null;
  }
  if (path === '/admin') {
    // Accept a tab in the hash (#/admin/weekly) so a refresh lands where
    // you were. Only rewrite when it is not an admin route at all —
    // clobbering it unconditionally is what sent every reload back to
    // the dashboard.
    if (!/^#\/admin(\/|$)/.test(window.location.hash)) window.location.hash = '#/admin';
    return <App />;
  }
  /* The app, as an angler sees it. Same bundle, same screens, no admin
     hash — so /admin still lands on the console and /app never does.

     No wrapper. The app chooses its layout from the WINDOW width, not
     from the box it is given, so forcing it into a 420px column made it
     pick the tablet layout and then squeeze four columns into a phone's
     width — clipped words and a header that did not fit. The ceiling
     belongs in containerMaxWidth(), where the layout engine can see it.
     To look at the phone layout, narrow the browser window: that is the
     same signal a phone gives it. */
  if (path === '/app') return <App />;

  if (path === '/testers') {
    return (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#0A1B2E' }} />}>
        <TestersPage />
      </Suspense>
    );
  }
  if (path === '/reset-password') {
    return (
      <Suspense fallback={<div style={{ minHeight: '100vh', background: '#0A1B2E' }} />}>
        <ResetPasswordPage />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<div style={{ minHeight: '100vh', background: '#0A1B2E' }} />}>
      <MarketingLanding />
    </Suspense>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>{pickRoot()}</ErrorBoundary>
    {Analytics && <Suspense fallback={null}><Analytics /></Suspense>}
  </React.StrictMode>
);
