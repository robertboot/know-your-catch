import React, { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import {
  Fish, ChevronLeft, BookOpen, Bell, ClipboardList, Camera,
  Home as HomeIcon, Settings as SettingsIcon,
} from 'lucide-react';
import { T, screenSize, containerMaxWidth, chromeHeights, typeScale, cols } from './theme.js';
import { ScreenSizeContext } from './screen-size.js';
import { DISCLAIMER_VERSION, DATA_VERSION } from './data.js';
import { loadState, saveState, defaultState, clearState } from './storage.js';
import { setErrorContext } from './error-log.js';
import { DEMO_EMAIL, buildDemoSeed } from './demo-seed.js';
import {
  migratePhotosToStore, regenerateThumbs, thumbRegenNeeded, markThumbRegenDone,
  initPhotoPaths,
  rehydrateAllMissing,
  getPhotoLog, subscribePhotoLog,
} from './photos-store.js';
import { refreshFeeds } from './regsync.js';
import { refreshSpecies, subscribe as subscribeSpecies } from './species-store.js';
import { initModel, getModelLog, getModelStatus } from './model-loader.js';
import { brandAsset, refreshBrandAssets, subscribe as subscribeBrand } from './brand-store.js';
import { refreshCategories, subscribe as subscribeCategories } from './categories-store.js';
import { fetchRegulations, subscribe as subscribeRegulations } from './regulations-store.js';
import {
  subscribe as subscribeAuth, signInWithPassword, signUp, resetPassword,
  hasLocalCredential, hasGuestAccess, markGuestAccess, isAdmitted,
} from './auth.js';
import {
  pullAll as cloudPullAll,
  syncChanges as cloudSyncChanges,
  subscribe as subscribeSyncStatus,
  getStatus as getSyncStatus,
  getLastSyncedAt as getCloudLastSynced,
  forceSync as cloudForceSync,
  mergeUserState as cloudMergeUserState,
} from './cloudsync.js';
import { SyncPill } from './auth-ui.jsx';
import { jurisdictionById, isStale, dataUrlToFile } from './helpers.js';
import { saveModelFeedback } from './training-store.js';
import { reconcileSuggestions } from './species-suggestions-store.js';
import {
  DisclaimerModal, JurisdictionPickerModal, InfoModal, KeepConfirmModal,
  FavoritePickerModal, AccountSetupModal, IdentificationConfirmCard,
  SignInModal,
  WelcomeIntroModal, FishingProfileSetupModal,
  CropStep,
} from './components.jsx';
import { PROFILE_FIELDS, profileFieldsComplete } from './screens2.jsx';
import {
  SplashScreen, HomeScreen, IdentifyScreen, CategoriesScreen, CategoryScreen, SearchScreen,
  PhotoAnalyzingScreen, PhotoResultScreen, WeatherForecastScreen,
} from './screens1.jsx';
import { OceanMapsScreen } from './screens_ocean.jsx';
import { getPhoto, openAppSettings } from './native.js';
import {
  SpeciesDetailScreen, RegulationsListScreen, RegulationDetailScreen,
  RegulationAlertsScreen,
  SpeciesListScreen, PBsScreen, PBDetailScreen, PBEntryScreen, SettingsScreen,
  CatchLogScreen, CatchEntryScreen, CatchDetailScreen, QuizScreen,
} from './screens2.jsx';
// Lazy-loaded: the whole screens_patterns module (charts, heat maps, and
// Leaflet) only matters on the Patterns tab. Splitting it keeps ~all of it
// out of the cold-start bundle.
const PatternsScreen = lazy(() => import('./screens_patterns.jsx').then(m => ({ default: m.PatternsScreen })));
const PlanTripScreen = lazy(() => import('./screens_plan.jsx').then(m => ({ default: m.PlanTripScreen })));
import NotificationsDrawer, { useAnnouncementInbox } from './notifications-inbox.jsx';
import { isAdminEmail } from './admin-emails.js';

// Web-only admin console. When __KYC_ADMIN__ is false (ios:build) the
// ternary constant-folds to null and Rollup drops both the dynamic
// import and the admin/ subtree from the bundle.
const AdminApp = __KYC_ADMIN__
  ? lazy(() => import('./admin/AdminApp.jsx'))
  : null;



const currentHashRoute = () =>
  (typeof window !== 'undefined' && window.location.hash.replace(/^#\/?/, '')) || '';

export default function App() {
  const [state, setState] = useState(defaultState);
  // Mirror of the latest state for background jobs (thumbnail regen)
  // that need to read current state without doing it inside a setState
  // updater, which StrictMode may invoke twice.
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);
  // photoThumbUrl() reads a module-level base URI resolved asynchronously
  // at boot. Nothing about that resolution is React state, so without an
  // explicit nudge the first render's thumbnails would stay broken until
  // some unrelated update happened to re-render.
  const [, setPhotoPathsReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  /* ?next=plan — the marketing hero sells the trip planner, so the
     account it just asked someone to make lands on the trip planner.
     Dropping them on Home means the first thing they see is not the
     thing they clicked. */
  const [stack, setStack] = useState(() => {
    const wantsPlan = typeof window !== 'undefined'
      && /(^|[?&])(next=plan|plan)(&|=|$)/.test(window.location.search);
    return wantsPlan ? [{ name: 'home' }, { name: 'plan' }] : [{ name: 'home' }];
  });
  const [showDisclaimer, setShowDisclaimer] = useState(false);
  const [disclaimerReadOnly, setDisclaimerReadOnly] = useState(false);
  const [showJur, setShowJur] = useState(false);
  const [showBoundaryInfo, setShowBoundaryInfo] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  const [showFavorites, setShowFavorites] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showSignInModal, setShowSignInModal] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const [showProfileSetup, setShowProfileSetup] = useState(false);
  // Home "Finish setup" nudge is dismissible per-session — a user
  // who tapped X on it doesn't get pestered until next launch.
  const [finishSetupDismissed, setFinishSetupDismissed] = useState(false);
  const [keepFor, setKeepFor] = useState(null);
  const [hashRoute, setHashRoute] = useState(currentHashRoute);
  // Bump on every species-store notify so components that read SPECIES
  // re-render when the overlay refreshes from Supabase.
  const [, setSpeciesVersion] = useState(0);
  // Responsive: 'phone' | 'tablet' | 'tablet-landscape'. Reflows the
  // outer container so iPad users don't get a 440px column marooned
  // in the middle of the screen. See theme.js for the breakpoints.
  const [size, setSize] = useState(screenSize);
  // Transient banner for the Quick Log flow's post-save confirmation
  // and for stale-quick-log reminders. Auto-clears after 2.4s.
  const [toast, setToast] = useState(null); // { text, kind: 'success' | 'nag' } | null
  // Cloud auth session + sync status. Session drives the sign-in
  // prompt on Logbook / PBs; syncStatus feeds the header pill.
  const [session, setSession] = useState(null);
  const [syncStatus, setSyncStatus] = useState(getSyncStatus());
  // Bell badge count — active + not-dismissed notifications
  // (announcements + launch emails). The drawer reads the same
  // hook internally so both stay in sync.
  const { unreadCount: inboxUnread } = useAnnouncementInbox({
    jurisdictionId: state?.jurisdiction || null,
    favorites: state?.favorites || null,
  });

  // Load persisted state on mount.
  useEffect(() => {
    const s = loadState();
    setState(s);
    setLoaded(true);
    // Onboarding chain: disclaimer → jurisdiction → account → favorites.
    // Disclaimer is accept-once for the app's lifetime — no forced
    // re-accept on version bumps. Apple's guidance only requires the
    // disclaimer be available to view, not re-accepted. The link in
    // Settings covers ongoing access. Once ANY accepted-version value
    // is on file we skip.
    // Onboarding chain: intro → disclaimer → jurisdiction → account
    // → favorites → profile. Each step is gated on the flag set by
    // the previous step so an existing user who already accepted
    // the disclaimer never sees intro or disclaimer again.
    // NOTE: account/profile registration is deliberately NOT in this
    // forced chain — species, regs, and the forecast must be reachable
    // with no sign-up (App Store 5.1.1(v)). Sign-in is offered on the
    // splash and prompted only when an account-based feature is used.
    if (!s.onboardingIntroSeen && !s.disclaimerAcceptedVersion) setShowIntro(true);
    else if (!s.disclaimerAcceptedVersion) setShowDisclaimer(true);
    else if (!s.jurisdiction) setShowJur(true);
    else if (!s.onboardingFavoritesComplete) setShowFavorites(true);
    else if (!s.onboardingProfileDone) setShowProfileSetup(true);

    // Background: migrate any legacy data-URL photos to the new
    // photos-store shape. On native (iOS) this writes each photo's
    // JPEG bytes to the app's Documents directory and replaces the
    // inline data URL with a { thumb, src, path } entry — gets the
    // bulk weight out of localStorage. Idempotent; entries already
    // in the new shape are skipped. Only swaps in the migrated state
    // when the angler hasn't already touched state mid-migration.
    const initialJson = JSON.stringify(s);
    // Resolve the Data-directory base BEFORE anything reads or writes a
    // thumbnail — photoThumbUrl needs it to rebuild URLs, and the
    // migration below writes thumb files.
    initPhotoPaths()
      .then(() => setPhotoPathsReady(true))
      // Restore any photo whose local file is gone, from its cloud copy,
      // ONCE at launch rather than lazily when a screen happens to be
      // opened online. A reinstall replaces the app container and every
      // saved photo's bytes go with it; repairing only what the angler
      // happens to view while connected leaves the rest blank the moment
      // they lose signal — which is when this app is actually used.
      // Fire-and-forget: never block boot on it.
      .then(() => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        // Delayed so first paint and initial data reads win the CPU and
        // radio; the sweep is background repair, never the UI path.
        setTimeout(() => rehydrateAllMissing(s)
          .then((r) => {
            if (r.restored) {
              // eslint-disable-next-line no-console
              console.log('[photos] rehydrated', r.restored, 'of', r.checked,
                          'cloud-backed photos;', r.failed, 'failed');
            }
          })
          .catch(() => { /* photos stay on the per-render fallback */ }), 5000);
      })
      .then(() => migratePhotosToStore(s)).then((migrated) => {
      if (migrated !== s) {
        setState(prev => {
          if (JSON.stringify(prev) !== initialJson) return prev;
          saveState(migrated);
          return migrated;
        });
      }
      // One-time thumbnail regeneration for photos saved before thumbs
      // moved to disk at 768px. Deferred well past first paint and run
      // one photo at a time — a fresh install has no photos, so new
      // users never execute this; only an existing library pays for it,
      // and it stays off the critical path either way.
      if (!thumbRegenNeeded()) return;
      setTimeout(() => {
        const before = stateRef.current;
        const beforeJson = JSON.stringify(before);
        regenerateThumbs(before).then((next) => {
          if (next === before) { markThumbRegenDone(); return; }
          setState(prev => {
            // Regen can take a while on a big library. If the angler
            // logged or edited a catch meanwhile, drop the result
            // rather than overwrite their work, and leave the flag
            // UNSET so the next launch retries — regenerateThumbs skips
            // entries already at size, so the retry is cheap.
            if (JSON.stringify(prev) !== beforeJson) return prev;
            saveState(next);
            markThumbRegenDone();
            return next;
          });
        }).catch(() => { /* leave unset; retry next launch */ });
      }, 4000);
    }).catch(() => {});
    // Refresh the regulations feed in the background (no-op until a feed
    // URL is configured; failures are silent — offline-first).
    refreshFeeds().catch(() => {});
    // Refresh species + brand + categories overlays from Supabase
    // (no-ops until env vars are set). Subscribers re-render when
    // overrides land.
    refreshSpecies().catch(() => {});
    refreshBrandAssets().catch(() => {});
    refreshCategories().catch(() => {});
    fetchRegulations().catch(() => {});
    // NOTE: the ML model (tfjs runtime + ~1 MB weights + ~3.6 MB WASM)
    // is intentionally NOT fetched here. Cold boot no longer pays that
    // cost — most launches are to check regulations or the logbook, not
    // to identify a fish. initModel() is deferred to the first time the
    // angler reaches the Fish-ID flow (see the effect below). It's
    // idempotent, so navigating in and out only kicks it off once.
  }, []);

  // Lazy model warm-up: the first time the user lands on any Fish-ID
  // screen, start fetching/caching the classifier in the background so
  // it's ready by the time they snap a photo. initModel() dedupes via
  // its in-flight promise, so this fires exactly once per session.
  // NOTE: read the active screen from `stack` (declared above), NOT the
  // `screen` const — that's defined much further down, so referencing it
  // in this effect's deps would hit its temporal dead zone and throw on
  // every render.
  const modelKickedRef = useRef(false);
  useEffect(() => {
    if (modelKickedRef.current) return;
    const name = stack[stack.length - 1]?.name;
    // catch_entry belongs here: logging a catch from Home runs Fish ID
    // on the first photo (openPhotoConfirm in screens2), and it was
    // missing from this list. An angler who only ever logged catches
    // that way never warmed the model, so it was never cached to
    // Filesystem — and offline, with nothing cached, DeepBlue can't
    // load at all and identifyPhoto falls through to the cloud.
    // Any screen that can reach identifyPhoto has to be listed here.
    const wantsModel = ['identify', 'photo_crop', 'photo_analyzing', 'photo_result',
                        'identify_confirm', 'catch_entry']
      .includes(name);
    if (!wantsModel) return;
    modelKickedRef.current = true;
    initModel().catch(() => {});
  }, [stack]);

  // Initialize the model UNCONDITIONALLY at boot.
  // CONTRACT (.claude/skills/offline-fishid-contract): DO NOT remove or
  // re-gate this behind a screen — that regression made "Check for
  // Updates" the app's real initializer for six builds. The lazy screen-gated
  // warm-up above dates from when init meant a 6 MB download; with the
  // model bundled, init is a local read and there is no reason to wait.
  // Build 198 proved the cost of waiting: launch -> Settings never
  // passed through a wantsModel screen, initModel never ran, status sat
  // at 'idle', and the model card read "Loading…" until the user pressed
  // Check for updates — which was acting as the app's real initializer.
  // A short defer keeps first paint ahead of the WASM bootstrap.
  useEffect(() => {
    const t = setTimeout(() => { initModel().catch(() => {}); }, 800);
    return () => clearTimeout(t);
  }, []);

  // Re-fetch the verified regulations overlay every time the app
  // returns to the foreground (not just cold boot). iOS keeps the
  // webview alive for days — without this, an angler who verified
  // new regs in the admin (or a season that flipped overnight) kept
  // seeing the stale overlay until they force-killed the app.
  // Throttled to once per 5 minutes so tab-switching on web doesn't
  // hammer Supabase. Offline failures stay silent — last-known-good
  // cache keeps rendering.
  const lastRegsFetchRef = useRef(Date.now());
  useEffect(() => {
    const REFETCH_MIN_MS = 5 * 60 * 1000;
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (Date.now() - lastRegsFetchRef.current < REFETCH_MIN_MS) return;
      lastRegsFetchRef.current = Date.now();
      fetchRegulations().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  // Overlay subscriptions: bump a version counter on every notify so
  // screens re-read the (mutated in place) SPECIES const + brandAsset()
  // lookups reflect the latest cache.
  useEffect(() => subscribeSpecies(() => setSpeciesVersion(v => v + 1)), []);
  useEffect(() => subscribeBrand(() => setSpeciesVersion(v => v + 1)), []);
  useEffect(() => subscribeCategories(() => setSpeciesVersion(v => v + 1)), []);
  useEffect(() => subscribeRegulations(() => setSpeciesVersion(v => v + 1)), []);
  // Auth + sync subscriptions.
  useEffect(() => subscribeAuth(setSession), []);
  useEffect(() => subscribeSyncStatus(setSyncStatus), []);

  // On sign-in: pull the server snapshot and merge with local. Server
  // wins on conflict — the state was already committed on this device
  // via update(), so anything server-only is a delta from another
  // device that we want. Local-only rows will get pushed by the
  // syncChanges hook on the next state write.
  const pullSessionRef = useRef(null);
  // Always-current auth uid, read by update()/sync so a stale closure
  // (a timer captured before a sign-out / user switch) can never push
  // the CURRENT user's data to a PREVIOUS user's Supabase row.
  const authUidRef = useRef(null);
  useEffect(() => { authUidRef.current = session?.user?.id || null; }, [session]);

  // App Review demo account — seed a sample logbook + PBs once so the
  // reviewer sees a populated app (catches are on-device, so a fresh
  // sign-in is otherwise empty). Only for DEMO_EMAIL, only when empty.
  useEffect(() => {
    const email = session?.user?.email;
    if (!email || email.toLowerCase() !== DEMO_EMAIL) return;
    try { if (localStorage.getItem('kyc_demo_seeded') === '1') return; } catch {}
    setState(prev => {
      try { localStorage.setItem('kyc_demo_seeded', '1'); } catch {}
      if ((prev.catchLog || []).length > 0) return prev; // don't clobber real data
      const seed = buildDemoSeed();
      const next = {
        ...prev,
        anglerName: prev.anglerName || 'Demo Angler',
        catchLog: seed.catchLog,
        pbs: { ...prev.pbs, ...seed.pbs },
      };
      saveState(next);
      return next;
    });
  }, [session]);
  useEffect(() => {
    const uid = session?.user?.id;
    // Reset the pull guard on sign-out so the next sign-in (even the
    // same user) re-pulls the server snapshot instead of silently
    // skipping it and drifting.
    if (!uid) { pullSessionRef.current = null; return; }
    if (pullSessionRef.current === uid) return;
    pullSessionRef.current = uid;
    let alive = true;
    (async () => {
      const snap = await cloudPullAll(uid);
      if (!alive || !snap) return;
      setState(prev => {
        const localById = new Map((prev.catchLog || []).map(c => [c.id, c]));
        for (const c of snap.catches) localById.set(c.id, c);
        const catchLog = Array.from(localById.values())
          .sort((a, b) => (b.dateIso || '').localeCompare(a.dateIso || ''));
        const pbs = { ...(prev.pbs || {}), ...snap.pbs };
        // If the server has this user's email + we don't have anglerEmail
        // set locally, adopt it so downstream views (share reports,
        // profile card) render nicely.
        const anglerEmail = (prev.anglerEmail || '').trim() || session.user?.email || '';
        // user_state: non-destructive merge — see cloudsync.mergeUserState.
        // Local wins for keys the server has never seen (a device that
        // was signed-out and populated favorites / units / notes
        // uploads those on the next syncChanges call). Server wins
        // when it has a non-empty value.
        const merged = cloudMergeUserState(prev, snap.userState);
        const next = { ...prev, ...merged, catchLog, pbs, anglerEmail };
        saveState(next);
        return next;
      });
      // Post-pull: reconcile custom-species suggestions with server
      // statuses. Admin-approved suggestions get their real species
      // id stamped into state.customSpecies AND every catchLog row
      // previously logged against the custom_XXX id is remapped to
      // the real species. Best-effort.
      try {
        // Sample the freshly-merged state via a no-op setState so we
        // reconcile against POST-pull data, not the useEffect closure.
        let curCustom = [];
        let curCatchLog = [];
        setState(prev => {
          curCustom = prev.customSpecies || [];
          curCatchLog = prev.catchLog || [];
          return prev;
        });
        const recon = await reconcileSuggestions({
          customSpecies: curCustom,
          catchLog: curCatchLog,
        });
        if (alive && recon.changed) {
          setState(prev => {
            const next = {
              ...prev,
              customSpecies: recon.customSpecies,
              catchLog: recon.catchLog,
            };
            saveState(next);
            return next;
          });
        }
      } catch {}
    })();
    return () => { alive = false; };
  }, [session]);

  // Hash routing — only used for /#/admin today. Any change to the
  // hash re-syncs the local route state so the admin console mounts
  // or unmounts accordingly.
  useEffect(() => {
    const onHash = () => setHashRoute(currentHashRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Auto-clear the transient toast after ~2.4s so the confirmation
  // banner from Quick Log doesn't linger.
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2400);
    return () => clearTimeout(t);
  }, [toast]);

  // On resume (tab / app visible again after being hidden), if the
  // logbook has any quick-log catches older than 24h, surface a soft
  // reminder so those don't drift indefinitely with no species set.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      const pending = (state.catchLog || []).filter(c =>
        c.status === 'quick'
        && c.dateIso && new Date(c.dateIso).getTime() < cutoff
      );
      if (pending.length > 0) {
        setToast({
          text: `${pending.length} ${pending.length === 1 ? 'catch needs' : 'catches need'} details`,
          kind: 'nag',
        });
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [state.catchLog]);

  // Watch window resize so iPad rotation between portrait / landscape
  // moves the container between the 720 / 900 width tiers live.
  useEffect(() => {
    const onResize = () => setSize(screenSize());
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, []);

  // Splash-dismiss timer. Auto-dismisses for a returning signed-in
  // angler OR a returning guest (both already admitted) after a 2.2s
  // hold. A brand-new, not-yet-admitted user stays on the splash with
  // the Sign in / Create account / Continue-without-an-account CTAs.
  useEffect(() => {
    if (!loaded) return;
    // Same admittance rule as the render gate below. Gating this on a
    // live `session` alone left an offline angler stuck on the splash
    // forever: the gate would have let them through, but nothing ever
    // dismissed the splash covering it.
    if (!session && !hasLocalCredential() && !hasGuestAccess()) return;
    const t = setTimeout(() => setShowSplash(false), 2200);
    return () => clearTimeout(t);
  }, [loaded, session]);

  // Splash auth modal state — Sign in and Create account both open
  // the same modal; splashInitialMode picks which tab starts active.
  /* /app?signup — the marketing site links straight to the create-account
     form. A visitor who clicked "Create account" and landed on a sign-in
     screen has to find the right tab before they can do the thing they
     asked for. */
  const signupLinked = typeof window !== 'undefined'
    && /(^|[?&])signup(=|&|$)/.test(window.location.search);
  const [splashSignInOpen, setSplashSignInOpen] = useState(signupLinked);
  const [splashInitialMode, setSplashInitialMode] = useState(signupLinked ? 'signup' : 'signin');

  const [saveError, setSaveError] = useState(null); // 'quota' | 'other' | null
  // Photo pipeline diagnostics — visible on-device via 5 taps on the
  // header logo, because three photo builds in a row could not be
  // observed in the field and each "fix" was flying blind.
  const [photoDiagOpen, setPhotoDiagOpen] = useState(false);
  const [photoLog, setPhotoLog] = useState([]);
  const _logoTaps = React.useRef({ n: 0, t: 0 });
  useEffect(() => subscribePhotoLog(() => setPhotoDiagOpen(open => {
    if (open) setPhotoLog(getPhotoLog());
    return open;
  })), []);
  const onLogoTap = () => {
    const now = Date.now();
    const r = _logoTaps.current;
    r.n = (now - r.t < 1500) ? r.n + 1 : 1;
    r.t = now;
    if (r.n >= 5) { r.n = 0; setPhotoLog(getPhotoLog()); setPhotoDiagOpen(v => !v); }
  };
  const [captureError, setCaptureError] = useState(null); // camera/library failure message

  // update() merges patch into state and persists. If localStorage
  // refuses the write (quota or otherwise) we surface a banner so the
  // angler knows their latest catch / PB / photo didn't actually
  // persist — silent swallow was the old behaviour and it cost data.
  const update = useCallback((patch) => {
    setState(prev => {
      const next = { ...prev, ...patch };
      const res = saveState(next);
      if (!res.ok) setSaveError(res.code);
      else if (saveError) setSaveError(null);
      // Fire-and-forget cross-device sync. syncChanges is debounced
      // per-record so a run of rapid edits collapses to one write.
      // Signed-out or no-Supabase = silent no-op.
      // Read the CURRENT uid from the ref (not the closure) so a stale
      // update() captured before a user switch pushes to the right row.
      const uid = authUidRef.current;
      if (uid) { try { cloudSyncChanges(prev, next, uid); } catch {} }
      return next;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveError, session]);

  const screen = stack[stack.length - 1];

  // Track recently-viewed species. Whenever the top screen is a
  // species detail, prepend that id to state.recentSpecies (dedup +
  // cap at 8). Cheap and centralized — every route that opens
  // species goes through push({ name: 'species', id }) so this catches
  // all of them without touching each caller.
  useEffect(() => {
    if (screen?.name !== 'species' || !screen.id) return;
    setState(prev => {
      const list = Array.isArray(prev.recentSpecies) ? prev.recentSpecies : [];
      const next = [screen.id, ...list.filter(x => x !== screen.id)].slice(0, 8);
      if (JSON.stringify(next) === JSON.stringify(list)) return prev;
      const merged = { ...prev, recentSpecies: next };
      saveState(merged);
      return merged;
    });
  }, [screen?.name, screen?.id]);

  // Scroll persistence across the stack. push()/reset() save the
  // current top's scroll position; a route-change effect resets to 0
  // for the new screen; pop() restores the saved position after the
  // next paint so back-navigation feels stable. Key by stack-index so
  // repeated visits to the same route don't stomp each other.
  const scrollByRouteRef = useRef({});
  const scrollRootRef = useRef(null);
  const currentScrollY = () => (scrollRootRef.current?.scrollTop ?? 0) || window.scrollY || 0;
  const setScrollY = (y) => {
    if (scrollRootRef.current) scrollRootRef.current.scrollTop = y;
    else window.scrollTo({ top: y, left: 0, behavior: 'instant' });
  };
  const push  = (s) => {
    scrollByRouteRef.current[stack.length - 1] = currentScrollY();
    setStack(st => [...st, s]);
  };
  const pop   = () => setStack(st => {
    if (st.length <= 1) return st;
    const nextLen = st.length - 1;
    const saved = scrollByRouteRef.current[nextLen - 1] || 0;
    // Restore after paint so the new screen's content is measurable.
    requestAnimationFrame(() => setScrollY(saved));
    return st.slice(0, -1);
  });
  const reset = (s) => {
    scrollByRouteRef.current = {};
    setStack(Array.isArray(s) ? s : [s]);
  };

  // On any forward route change, scroll the content region to top.
  // Depends on the full stack length + the top screen's identity so
  // pushing a new species detail or swapping the top screen mid-stack
  // both trigger the reset. Restored-scroll on pop() runs after this
  // effect and overrides the top-scroll (later effect wins).
  useEffect(() => {
    if (scrollRootRef.current) scrollRootRef.current.scrollTop = 0;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [stack.length, screen.name, screen.id, screen.speciesId, screen.editingId, screen.catId]);

  // App-wide session gate: the splash renders whenever we're loading
  // OR the angler is signed out. There is no signed-out branch inside
  // the app itself — Settings, Home, Logbook etc. all render only
  // when the angler is admitted. This makes it structurally impossible
  // for any screen to show a stale "Sign in" affordance to a signed-in
  // user, or to show real data to a signed-out one.
  //
  // Admittance is NOT "do we hold a live token". Supabase access
  // tokens expire hourly and refreshing one needs network, so gating
  // on `session` alone locked anglers out of their own local catches
  // whenever they were offshore with an expired token — the single
  // place the app most has to work. hasLocalCredential() is the
  // durable half: this device signed in and never signed out.
  //
  // Cloud features degrade on their own from here. Every network call
  // already bails on a missing token (see tryCloudIdentify's 'signed
  // out' bail and cloudsync), and RLS enforces access server-side, so
  // admitting an angler on the offline marker exposes nothing beyond
  // what is already on their phone.
  // Admittance: a real session, a durable local credential, OR the
  // angler chose "Browse without an account". Guest access is what
  // keeps non-account content (species, regs, forecast) reachable with
  // no forced registration — App Store guideline 5.1.1(v).
  // Crash reports are useless without this: which screen, whether the
  // angler had picked waters, and which build.
  useEffect(() => {
    setErrorContext({
      screen: screen?.name || null,
      hasJurisdiction: !!state.jurisdiction,
      appVersion: DATA_VERSION,
    });
  }, [screen?.name, state.jurisdiction]);
  // HOOK ORDER: must stay ABOVE the splash early-return below — build 203
  // shipped it after the return and every launch threw React #310.

  /* The web requires a real account; the app does not.
     Guest access exists for App Store guideline 5.1.1(v) — non-account
     content has to be reachable without forced registration — and that
     rule is about the App Store, not reelintel.ai. hasLocalCredential()
     is the offline-durability half, for a phone twenty miles out with an
     expired token; a browser is not that. So on the web, a session or
     nothing. */
  const admitted = isAdmitted({
    isWeb: __KYC_WEB__,
    session,
    localCredential: hasLocalCredential(),
    guestAccess: hasGuestAccess(),
  });
  if (showSplash || !loaded || !admitted) {
    const showLogin = loaded && !admitted;
    return (
      <>
        <SplashScreen
          showLogin={showLogin}
          onContinue={() => loaded && admitted && setShowSplash(false)}
          onSignIn={() => { setSplashInitialMode('signin'); setSplashSignInOpen(true); }}
          onCreateAccount={() => { setSplashInitialMode('signup'); setSplashSignInOpen(true); }}
          // No guest route on the web — the button is absent rather than
          // present and refusing, so nobody is offered a door that is
          // locked.
          onBrowse={__KYC_WEB__ ? null : () => { markGuestAccess(); setShowSplash(false); }}
        />
        {splashSignInOpen && (
          <SignInModal
            initialEmail={state.anglerEmail || ''}
            initialMode={splashInitialMode}
            onClose={() => setSplashSignInOpen(false)}
            onSignIn={async ({ email, password }) => {
              const res = await signInWithPassword({ email, password });
              if (res?.ok) update({ anglerEmail: email });
              return res;
            }}
            onSignUp={async ({ email, password }) => {
              const res = await signUp({ email, password });
              if (res?.ok) update({ anglerEmail: email });
              return res;
            }}
            onResetPassword={async ({ email }) => {
              const res = await resetPassword({ email });
              if (res?.ok) update({ anglerEmail: email });
              return res;
            }}
          />
        )}
      </>
    );
  }

  // /#/admin — web build only. On reelintel.ai this is reachable via
  // /admin (main.jsx normalises the pathname into the hash before
  // mount). Admin surfaces are gated by:
  //   1. Signed-in Supabase session (real, verified email)
  //   2. Email matches the admin allowlist (currently one address)
  // Fallback to state.anglerEmail is kept for iOS dev / gh-pages
  // preview where the session may not be present, but on the web
  // build we require a real session to prevent anyone from unlocking
  // admin by typing an email into onboarding.
  if (__KYC_ADMIN__ && AdminApp && (hashRoute === 'admin' || hashRoute.startsWith('admin/'))) {
    const sessionEmail = (session?.user?.email || '').trim().toLowerCase();
    const localEmail   = (state.anglerEmail   || '').trim().toLowerCase();
    const authedEmail  = __KYC_WEB__ ? sessionEmail : (sessionEmail || localEmail);

    // Signed out on the web deploy → show the sign-in modal only. No
    // hint of what /admin is for. Search engines can't index this
    // (public/robots.txt Disallow /admin).
    if (__KYC_WEB__ && !session) {
      return (
        <div style={{
          minHeight: '100vh', background: T.bgDeep, color: T.parchment,
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
        }}>
          <div style={{
            maxWidth: 380, width: '100%',
            background: T.card, border: `1px solid ${T.cardEdge}`, borderRadius: 16,
            padding: '28px 24px',
          }}>
            <div style={{ fontSize: 25, fontWeight: 800, color: T.ink, marginBottom: 10 }}>Sign in</div>
            <p style={{ fontSize: 15, color: T.inkSoft, lineHeight: 1.55, margin: '0 0 16px' }}>
              Enter your email and password.
            </p>
            <SignInModal
              initialEmail={state.anglerEmail || ''}
              initialMode="signin"
              onClose={() => {}}
              onSignIn={async ({ email, password }) => {
                const res = await signInWithPassword({ email, password });
                if (res?.ok) update({ anglerEmail: email });
                return res;
              }}
              onSignUp={async ({ email, password }) => {
                const res = await signUp({ email, password });
                if (res?.ok) update({ anglerEmail: email });
                return res;
              }}
              onResetPassword={async ({ email }) => {
                const res = await resetPassword({ email });
                if (res?.ok) update({ anglerEmail: email });
                return res;
              }}
            />
          </div>
        </div>
      );
    }

    if (authedEmail && isAdminEmail(authedEmail)) {
      return (
        <Suspense fallback={<SplashScreen />}>
          <AdminApp
            localAnglerEmail={state.anglerEmail}
            onExit={() => { window.location.hash = ''; }}
          />
        </Suspense>
      );
    }

    // Signed in but not on the allowlist — no info leak about what
    // this URL does. Force sign-out button.
    if (__KYC_WEB__ && session) {
      return (
        <div style={{
          minHeight: '100vh', background: T.bgDeep, color: T.parchment,
          display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
        }}>
          <div style={{
            maxWidth: 380, width: '100%', textAlign: 'center',
            background: T.card, border: `1px solid ${T.cardEdge}`, borderRadius: 16,
            padding: '28px 24px',
          }}>
            <div style={{ fontSize: 20, fontWeight: 800, color: T.ink, marginBottom: 8 }}>Not authorized</div>
            <p style={{ fontSize: 15, color: T.inkSoft, lineHeight: 1.55, margin: '0 0 20px' }}>
              This account doesn't have access.
            </p>
            <button
              onClick={async () => {
                const { signOut } = await import('./auth.js');
                await signOut();
                window.location.href = '/';
              }}
              style={{
                background: T.brass, color: T.oceanDeep, border: 'none',
                padding: '10px 20px', borderRadius: 8, fontSize: 15, fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      );
    }
  }

  const jurisdiction = jurisdictionById(state.jurisdiction);
  const stale = isStale(state.syncMeta);

  /* Shared post-capture pipeline for both camera entry points.
     Only the capture invocation differs:
       - Home hero "Log Your Catch" button → source: 'prompt' (system
         picker offering Take Photo or Choose from Library)
       - Footer center tab action → source: 'camera' (camera-direct,
         no chooser, straight to the live viewfinder)
     After capture: photo_analyzing runs identifyPhoto on-device and
     lands on catch_entry with photo + top species + confidence pre-
     filled. Fully offline. */
  const startCaptureFlow = async (source = 'prompt') => {
    let dataUrl = null;
    try {
      dataUrl = await getPhoto({ source });
    } catch (e) {
      // Real failure (permission, plugin, device space) — say so rather
      // than leaving the button looking inert.
      setCaptureError({
        message: e?.message || 'The camera or photo library did not open.',
        code: e?.code || 'other',
      });
      return;
    }
    if (!dataUrl) {
      // Native camera denial: drop the angler on catch_entry with no
      // photo so they can still log manually. Chooser cancels stay
      // on the current screen (empty-handed but intentional).
      if (source === 'camera') push({ name: 'catch_entry' });
      return;
    }
    // Straight to analyzing → catch-entry confirm. No forced crop page:
    // the confirm page already offers an optional Crop button, so the
    // angler is never blocked on framing before seeing the result.
    /* Crop FIRST, then identify.

     Measured across three photos: DeepBlue is confidently WRONG whenever
     the fish doesn't fill the frame (0.75, 0.84, 0.86 — all wrong) and
     right, often at 0.99, when it does. Cropping is the highest-leverage
     step in the whole pipeline.

     fd4a302 removed this page to save a tap, which made cropping
     something the angler only discovers after a wrong answer. Auto-
     detecting the fish would be better still, but neither Vision
     saliency nor foreground segmentation can isolate a fish (both select
     the angler), so the reliable version is: hand them the crop box and
     let them place it. Skip is still one tap for anyone who doesn't want
     it. */
    push({ name: 'photo_crop', imageDataUrl: dataUrl, fromCapture: true });
  };

  // Legacy-user "Finish setup" nudge. Fires when the required step
  // (jurisdiction) is missing or the optional profile is incomplete
  // AND the user hasn't explicitly dismissed the chip this session.
  // The step it opens is the FIRST missing one.
  const missingSetup = (
    !state.jurisdiction ||
    !profileFieldsComplete(state)
  );
  const startFinishSetup = () => {
    if (!state.jurisdiction) setShowJur(true);
    else if (!profileFieldsComplete(state)) setShowProfileSetup(true);
  };

  const homeProps = {
    state, jurisdiction, stale, screenSize: size,
    onChangeJurisdiction: () => setShowJur(true),
    finishSetupVisible: missingSetup && !finishSetupDismissed && !!state.disclaimerAcceptedVersion,
    onFinishSetup: startFinishSetup,
    onDismissFinishSetup: () => setFinishSetupDismissed(true),
    onIdentify:   () => push({ name: 'identify' }),
    // Fish ID upload → straight to analyzing → results. No manual crop
    // page: the angler wants the answer, not a framing chore. (Crop
    // stays available on the catch-entry confirm page when logging.)
    onUploadPhoto:(dataUrl) => push({ name: 'photo_crop', imageDataUrl: dataUrl }),
    onBrowse:     () => push({ name: 'categories' }),
    onCompare:    () => push({ name: 'species_list' }),
    onRegulations:() => push({ name: 'regulations' }),
    onRegulationAlerts: () => push({ name: 'regulation_alerts' }),
    onQuiz:        () => push({ name: 'quiz' }),
    onReport:     () => push({ name: 'catch_entry' }),
    // Home hero — two distinct entry points share the same post-
    // capture pipeline, only the native picker differs:
    //   onCapture             → camera-direct (source='camera')
    //   onSelectFromLibrary   → library-only (source='library')
    //   onLogMenu             → legacy prompt (kept as safety fallback)
    onLogMenu:            () => startCaptureFlow('prompt'),
    onCapture:            () => startCaptureFlow('camera'),
    onSelectFromLibrary:  () => startCaptureFlow('library'),
    onPatterns:   () => push({ name: 'patterns' }),
    onForecast:   () => push({ name: 'forecast' }),
    onOceanMaps:  (layer) => push({ name: 'oceanmaps', layer }),
    onPlanTrip:   () => push({ name: 'plan' }),
    onSpecies:    (id) => push({ name: 'species', id }),
    onSpeciesList:() => push({ name: 'species_list' }),
    onPBs:        () => push({ name: 'pbs' }),
    onViewCatch:  (id) => push({ name: 'catch_detail', id }),
    onViewCatches: () => push({ name: 'catch_log' }),
  };

  // Build the body based on current screen.
  let body;
  switch (screen.name) {
    case 'home':
      body = <HomeScreen {...homeProps} />;
      break;
    case 'identify':
      body = <IdentifyScreen
        state={state}
        jurisdiction={jurisdiction}
        autoScan={screen.autoScan}
        onExitHome={() => reset([{ name: 'home' }])}
        onPhoto={(dataUrl) => push({ name: 'photo_crop', imageDataUrl: dataUrl })}
        onBrowse={() => push({ name: 'categories' })}
        onCategory={(catId) => push({ name: 'category', catId })}
        onSearch={() => push({ name: 'search' })}
        onQuiz={() => push({ name: 'quiz' })}
        onSpecies={(id) => push({ name: 'species', id })}
      />;
      break;
    case 'plan':
      body = (
        <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: T.inkMute }}>Loading…</div>}>
          <PlanTripScreen state={state} jurisdiction={jurisdiction} tier={size} onForecast={(at) => push({ name: 'forecast', at })} />
        </Suspense>
      );
      break;

    case 'patterns':
      body = (
        <Suspense fallback={<div style={{ padding: 40, textAlign: 'center', color: T.inkMute }}>Loading patterns…</div>}>
          <PatternsScreen
            state={state}
            onPickSpecies={(id) => push({ name: 'species', id })}
            onLogCatch={() => push({ name: 'identify', autoScan: true })}
          />
        </Suspense>
      );
      break;
    case 'photo_crop':
      body = <CropStep
        imageSrc={screen.imageDataUrl}
        onCancel={() => {
          // "Retake" — throw away this photo, back to the flow the user
          // came from. From the capture flow, drop the crop screen and
          // let the tab/home state resurface. From the Identify tab
          // upload, do the same.
          setStack(st => st.filter(s => s.name !== 'photo_crop'));
        }}
        onSkip={() => {
          // Pass the original through unchanged — same result the app
          // produced before the crop step existed.
          setStack(st => [...st.slice(0, -1), {
            name: 'photo_analyzing',
            imageDataUrl: screen.imageDataUrl,
            fromCapture: screen.fromCapture,
          }]);
        }}
        onConfirm={({ dataUrl, bbox }) => {
          // Persist BOTH: the original for the logbook + the crop for
          // inference. The catch record picks these up via prefilledPhoto
          // (original) + photoCrop (cropped) when we route to catch_entry.
          setStack(st => [...st.slice(0, -1), {
            name: 'photo_analyzing',
            imageDataUrl: dataUrl,
            originalDataUrl: screen.imageDataUrl,
            cropBbox: bbox,
            fromCapture: screen.fromCapture,
          }]);
        }}
      />;
      break;
    case 'photo_analyzing':
      body = <PhotoAnalyzingScreen
        imageDataUrl={screen.imageDataUrl}
        jurisdictionId={jurisdiction?.id || null}
        onResult={(result) => {
          // Capture-flow origin: interpose the identification
          // confirmation card between the analyzing animation and
          // catch_entry. The card gives the angler 3s to accept or
          // correct the model's pick. If identifyPhoto returns no
          // resolvable species (or confidence is really low with no
          // top candidate) we skip the card and land straight on
          // catch_entry so they can pick manually — no wasted step.
          if (screen.fromCapture) {
            const top = (result && result.candidates && result.candidates[0]) || null;
            const aiIdentifiedSpeciesId = top ? top.speciesId : null;
            const aiConfidence =
              result && typeof result.confidenceScore === 'number' ? result.confidenceScore
              : result?.confidence === 'high'   ? 0.85
              : result?.confidence === 'medium' ? 0.55
              : result?.confidence === 'low'    ? 0.30
              : null;
            // originalDataUrl (if any) is the full-res photo the user
            // captured before the crop step; imageDataUrl is what was
            // fed to the model (potentially cropped). The logbook wants
            // the original for display, so prefilledPhoto uses it when
            // available.
            const originalForLog = screen.originalDataUrl || screen.imageDataUrl;
            // ALWAYS open the Review catch overlay — even with no
            // confident ID. The overlay handles the no-species case
            // (shows a "pick the species" button), so the angler gets
            // the same review page every time instead of being dumped
            // into the bare editing form when the model is unsure.
            setStack(st => [...st.slice(0, -1), {
              name: 'catch_entry',
              aiIdentifiedSpeciesId,
              aiConfidence,
              confirmPhoto: {
                imageDataUrl: originalForLog,
                aiIdentifiedSpeciesId,
                aiConfidence,
                candidates: (result?.candidates || []).slice(0, 5),
              },
            }]);
            return;
          }
          // Legacy Fish-ID-tab flow: results screen with candidates.
          setStack(st => [...st.slice(0, -1), {
            name: 'photo_result',
            imageDataUrl: screen.imageDataUrl,
            originalDataUrl: screen.originalDataUrl,
            result,
          }]);
        }}
      />;
      break;
    case 'identify_confirm':
      body = <IdentificationConfirmCard
        imageDataUrl={screen.imageDataUrl}
        aiIdentifiedSpeciesId={screen.aiIdentifiedSpeciesId}
        aiConfidence={screen.aiConfidence}
        onConfirm={() => {
          setStack(st => [...st.slice(0, -1), {
            name: 'catch_entry',
            preselectSpeciesId: screen.aiIdentifiedSpeciesId,
            prefilledPhoto: screen.originalDataUrl || screen.imageDataUrl,
            aiIdentifiedSpeciesId: screen.aiIdentifiedSpeciesId,
            aiConfidence: screen.aiConfidence,
            aiWasConfirmed: true,
          }]);
        }}
        onCorrect={() => {
          // Skip to catch_entry with no species preselection so the
          // angler picks from the dropdown. The AI's original pick
          // + confidence + aiWasConfirmed:false ride along so we can
          // measure the model's real-world accuracy later.
          setStack(st => [...st.slice(0, -1), {
            name: 'catch_entry',
            prefilledPhoto: screen.originalDataUrl || screen.imageDataUrl,
            aiIdentifiedSpeciesId: screen.aiIdentifiedSpeciesId,
            aiConfidence: screen.aiConfidence,
            aiWasConfirmed: false,
          }]);
        }}
        onSuggestNew={() => {
          // Fish isn't in the database at all — catch entry with the
          // add-species modal open; local placeholder + admin review.
          setStack(st => [...st.slice(0, -1), {
            name: 'catch_entry',
            prefilledPhoto: screen.originalDataUrl || screen.imageDataUrl,
            aiIdentifiedSpeciesId: screen.aiIdentifiedSpeciesId,
            aiConfidence: screen.aiConfidence,
            aiWasConfirmed: false,
            openSuggestOnMount: true,
          }]);
        }}
      />;
      break;
    case 'photo_result':
      body = <PhotoResultScreen
        result={screen.result}
        imageDataUrl={screen.imageDataUrl}
        jurisdiction={jurisdiction}
        onViewRegs={(sid) => push({ name: 'species', id: sid })}
        onViewSpecies={(sid) => push({ name: 'species', id: sid })}
        onPickSpecies={(id) => push({ name: 'species', id })}
        onConfirmSave={(topPickSpeciesId) => {
          // Save & Continue tapped when the feedback strip is unset
          // — implicit model_confirmation fire + navigate. Fire is
          // fire-and-forget so offline / network hiccups don't gate
          // saving the catch.
          dataUrlToFile(screen.imageDataUrl, 'confirmation.jpg').then((file) => {
            if (file) saveModelFeedback({
              file, speciesId: topPickSpeciesId,
              originalSpeciesId: topPickSpeciesId,
              source: 'model_confirmation',
            }).catch(() => {});
          });
          push({ name: 'catch_entry', preselectSpeciesId: topPickSpeciesId, prefilledPhoto: screen.originalDataUrl || screen.imageDataUrl });
        }}
        onConfirmFeedbackOnly={(topPickSpeciesId) => {
          // CONFIRM — fire model_confirmation but don't navigate; the
          // user stays on the result screen.
          dataUrlToFile(screen.imageDataUrl, 'confirmation.jpg').then((file) => {
            if (file) saveModelFeedback({
              file, speciesId: topPickSpeciesId,
              originalSpeciesId: topPickSpeciesId,
              source: 'model_confirmation',
            }).catch(() => {});
          });
        }}
        onCorrectFeedbackOnly={(correctSpeciesId, originalSpeciesId) => {
          // CONFIRM after a correction — bank the corrected label as
          // model_correction training data, stay on the result screen.
          dataUrlToFile(screen.imageDataUrl, 'correction.jpg').then((file) => {
            if (file) saveModelFeedback({
              file, speciesId: correctSpeciesId,
              originalSpeciesId,
              source: 'model_correction',
            }).catch(() => {});
          });
        }}
        onScanAnother={() => {
          // Discard this ID (nothing logged/saved) and jump straight
          // back to the scanner with the photo picker auto-opening.
          reset([{ name: 'home' }, { name: 'identify', autoScan: true }]);
        }}
        onSaveWithoutFeedback={(topPickSpeciesId) => {
          // Save tapped after the strip already banked the confirmation
          // — just navigate; skip the double-fire.
          push({ name: 'catch_entry', preselectSpeciesId: topPickSpeciesId, prefilledPhoto: screen.originalDataUrl || screen.imageDataUrl });
        }}
        onCorrectSave={(correctSpeciesId, originalSpeciesId) => {
          dataUrlToFile(screen.imageDataUrl, 'correction.jpg').then((file) => {
            if (file) saveModelFeedback({
              file, speciesId: correctSpeciesId,
              originalSpeciesId,
              source: 'model_correction',
            }).catch(() => {});
          });
          push({ name: 'catch_entry', preselectSpeciesId: correctSpeciesId, prefilledPhoto: screen.originalDataUrl || screen.imageDataUrl });
        }}
        onSuggestNew={() => {
          // Unknown fish — route to catch entry with the scanned photo
          // attached and the add-species modal open. The species lands
          // locally right away and queues for admin review.
          push({
            name: 'catch_entry',
            prefilledPhoto: screen.originalDataUrl || screen.imageDataUrl,
            openSuggestOnMount: true,
          });
        }}
        onRetake={() => setStack(st => st.filter(s => s.name !== 'photo_crop' && s.name !== 'photo_analyzing' && s.name !== 'photo_result'))}
        onCropRetry={() => {
          // Crop the ORIGINAL photo, then re-run the identify pipeline.
          // Replace this result with the crop step (CropStep → analyzing
          // → a fresh photo_result).
          setStack(st => [...st.slice(0, -1), {
            name: 'photo_crop',
            imageDataUrl: screen.originalDataUrl || screen.imageDataUrl,
            fromCapture: screen.fromCapture,
          }]);
        }}
        onManual={() => reset([{ name: 'home' }, { name: 'identify' }, { name: 'categories' }])}
      />;
      break;
    case 'categories':
      body = <CategoriesScreen onPick={(catId) => push({ name: 'category', catId })} />;
      break;
    case 'category':
      body = <CategoryScreen catId={screen.catId} state={state} update={update} onPick={(id) => push({ name: 'species', id })} />;
      break;
    case 'search':
      body = <SearchScreen state={state} onPick={(id) => push({ name: 'species', id })} />;
      break;
    case 'species':
      body = <SpeciesDetailScreen
        id={screen.id} state={state} jurisdiction={jurisdiction} stale={stale}
        onLookalike={(otherId) => push({ name: 'species', id: otherId })}
        onAddPB={() => push({ name: 'catch_entry', preselectSpeciesId: screen.id })}
        onFullRegs={() => push({ name: 'regulation', id: screen.id })}
        onKeep={setKeepFor}
        update={update}
      />;
      break;
    case 'regulations':
      body = <RegulationsListScreen state={state} jurisdiction={jurisdiction} update={update} onPick={(id) => push({ name: 'regulation', id })} />;
      break;
    case 'regulation_alerts':
      body = <RegulationAlertsScreen state={state} jurisdiction={jurisdiction} onPick={(id) => push({ name: 'regulation', id })} onEditFavorites={() => setShowFavorites(true)} />;
      break;
    case 'forecast':
      body = <WeatherForecastScreen jurisdiction={jurisdiction} state={state} update={update} at={screen.at || null} onOceanMaps={(layer) => push({ name: 'oceanmaps', layer })} />;
      break;
    case 'oceanmaps':
      body = <OceanMapsScreen isTablet={size === 'tablet' || size === 'tablet-landscape'} initialLayer={screen.layer} state={state} />;
      break;
    case 'quiz':
      body = <QuizScreen state={state} jurisdiction={jurisdiction}
        update={update}
        onPickSpecies={(id) => push({ name: 'species', id })}
        onBack={pop} />;
      break;
    case 'catch_log':
      body = <CatchLogScreen
        state={state}
        signedIn={!!session}
        onNew={() => push({ name: 'catch_entry' })}
        onView={(id) => push({ name: 'catch_detail', id })}
        onViewPB={(speciesId) => push({ name: 'pb_detail', speciesId })}
        onPatterns={() => push({ name: 'patterns' })}
      />;
      break;
    case 'catch_entry':
      body = <CatchEntryScreen
        state={state} jurisdiction={jurisdiction} update={update}
        editingId={screen.editingId}
        preselectSpeciesId={screen.preselectSpeciesId}
        prefilledPhoto={screen.prefilledPhoto}
        aiConfidence={screen.aiConfidence}
        aiIdentifiedSpeciesId={screen.aiIdentifiedSpeciesId}
        aiWasConfirmed={screen.aiWasConfirmed}
        openUploadOnMount={screen.openUploadOnMount}
        openSuggestOnMount={screen.openSuggestOnMount}
        confirmPhoto={screen.confirmPhoto}
        onDone={() => reset([{ name: 'catch_log' }])}
        onCancel={pop}
        onHome={() => reset([{ name: 'home' }])}
      />;
      break;
    case 'catch_detail':
      body = <CatchDetailScreen id={screen.id} state={state} update={update} onEdit={() => push({ name: 'catch_entry', editingId: screen.id })} onBack={pop} />;
      break;
    case 'regulation':
      body = <RegulationDetailScreen id={screen.id} state={state} jurisdiction={jurisdiction} stale={stale} onSpecies={() => push({ name: 'species', id: screen.id })} onAddPB={() => push({ name: 'pb_entry', speciesId: screen.id })} />;
      break;
    case 'species_list':
      body = <SpeciesListScreen state={state} jurisdiction={jurisdiction} update={update} onPick={(id) => push({ name: 'species', id })} />;
      break;
    case 'pbs':
      body = <PBsScreen state={state}
        signedIn={!!session}
        onView={(id) => push({ name: 'pb_detail', speciesId: id })}
        onLogCatch={() => push({ name: 'catch_entry' })}
        onViewCatches={() => push({ name: 'catch_log' })} />;
      break;
    case 'pb_detail':
      body = <PBDetailScreen speciesId={screen.speciesId} state={state} update={update}
                onEdit={() => {
                  // PBs are now derived from logged catches. If we know
                  // which catch this PB came from, edit that catch.
                  // Otherwise fall back to the legacy PB Entry editor.
                  const pb = state.pbs?.[screen.speciesId];
                  if (pb?.catchId && (state.catchLog || []).some(c => c.id === pb.catchId)) {
                    push({ name: 'catch_entry', editingId: pb.catchId });
                  } else {
                    push({ name: 'pb_entry', speciesId: screen.speciesId, edit: true });
                  }
                }}
                onBack={pop} />;
      break;
    case 'pb_entry':
      body = <PBEntryScreen speciesId={screen.speciesId} edit={screen.edit} state={state} jurisdiction={jurisdiction} update={update} onDone={pop} />;
      break;
    case 'settings':
      body = <SettingsScreen state={state} jurisdiction={jurisdiction} update={update}
                session={session}
                syncStatus={syncStatus}
                lastSyncedAt={getCloudLastSynced()}
                onForceSync={() => { const uid = session?.user?.id; if (uid) cloudForceSync(state, uid); }}
                onChangeJurisdiction={() => setShowJur(true)}
                onShowDisclaimer={() => { setDisclaimerReadOnly(true); setShowDisclaimer(true); }}
                onEditFavorites={() => setShowFavorites(true)}
                onEditAccount={() => setShowAccount(true)}
                onSignIn={() => setShowSignInModal(true)}
                onDeleted={() => {
                  // Account + cloud data are gone server-side and auth
                  // markers cleared; wipe local app data and hard-reload
                  // to a clean, signed-out splash.
                  try { clearState(); } catch {}
                  window.location.reload();
                }} />;
      break;
    default:
      body = <HomeScreen {...homeProps} />;
  }

  const isHome = screen.name === 'home';
  const activeTab =
    isHome ? 'home' :
    ['regulations', 'regulation'].includes(screen.name) ? 'regulations' :
    ['catch_log', 'catch_entry', 'catch_detail', 'pbs', 'pb_detail', 'pb_entry'].includes(screen.name) ? 'logbook' :
    screen.name === 'quiz' ? 'quiz' :
    screen.name === 'settings' ? '' :
    'species';

  const speciesActive = ['species_list', 'species', 'categories', 'category', 'search'].includes(screen.name);

  const chrome = chromeHeights(size);
  /* A browser window wide enough for a menu gets one.
     The bottom tab bar is a phone convention: on a desktop the pointer
     starts at the top of the window, every other site puts navigation
     there, and a bar pinned to the bottom of a 27-inch monitor is a
     long way from whatever the angler was reading. iOS and narrow
     windows keep the tab bar — it is right there under the thumb. */
  const topNav = __KYC_WEB__ && size !== 'phone';
  const type = typeScale(size);
  const gridCols = cols(size);
  const screenCtx = { size, type, cols: gridCols, chrome };
  return (
    <ScreenSizeContext.Provider value={screenCtx}>
    <div data-screen-size={size} style={{
      background: T.bgGradient, minHeight: '100vh', color: T.ink,
      maxWidth: containerMaxWidth(size), margin: '0 auto', position: 'relative',
      boxShadow: '0 0 60px rgba(0,0,0,0.5)',
      fontSize: type.body,
      // Push the chrome-height CSS vars into the tree so the safe-area
      // content-region padding scales with tablet.
      /* The menu row makes the header taller; the scroll region pads by
         this var, so it has to carry the whole thing or the first card
         sits under the menu. */
      '--kyc-header-height': `${chrome.header + (topNav ? 44 : 0)}px`,
      '--kyc-footer-height': `${topNav ? 0 : chrome.footer}px`,
      /* The capture button is seated in a socket that rises above the tab
         bar, so the bar is taller than its own height says. Padding the
         content by the bar alone left the last line of every screen under
         that circle — on Plan Your Trip, under the camera. */
      '--kyc-footer-overhang': `${topNav ? 0 : (size === 'phone' ? 36 : 40)}px`,
    }}>
      {/* Top app bar — fixed to the viewport with safe-area padding so
          the header can't scroll into the iOS status bar area. Centered
          via the same maxWidth as the outer container. */}
      <div style={{
        background: T.oceanDeep, color: T.parchment,
        padding: 0, paddingTop: 'env(safe-area-inset-top)',
        display: 'flex',
        /* Two rows in a browser. On one line the logo, five links, the
           capture button, the sync pill and the gear ran into each other
           — "Fish Quiz" was printed under "Log a catch". The menu gets
           its own row, the way a website's does. */
        flexDirection: topNav ? 'column' : 'row',
        alignItems: topNav ? 'stretch' : 'center',
        justifyContent: 'space-between', gap: 0,
        borderBottom: `1px solid ${T.cardEdge}`,
        position: 'fixed', top: 0, left: 0, right: 0,
        maxWidth: containerMaxWidth(size), margin: '0 auto',
        zIndex: 50,
      }}>
      <div style={{ display: 'flex', alignItems: 'center',
                    justifyContent: 'space-between', gap: 8, width: '100%' }}>
        {/* Header left cluster. Layout, left-to-right:
              1. Back chevron  — only when stack.length > 1
              2. ReelIntel wordmark — ALWAYS renders (any screen, any depth).
                 Tapping resets the stack to home.
            The wordmark MUST be present on every screen — if this <img> is
            ever conditionally skipped we regress the "logo missing on
            non-home pages" bug. The render-time assertion below fires a
            console.warn so any future regression surfaces during dev/QA. */}
        <div style={{ display: 'flex', alignItems: 'center',
                      flex: topNav ? '0 0 auto' : 1, minWidth: 0, height: chrome.header }}>
          {stack.length > 1 && (
            <button
              onClick={pop}
              aria-label="Back"
              style={{
                background: 'transparent', border: 'none', color: T.parchment,
                padding: '0 4px 0 10px', cursor: 'pointer',
                display: 'flex', alignItems: 'center', flexShrink: 0,
              }}
            >
              <ChevronLeft size={22} strokeWidth={2.2} />
            </button>
          )}
          <button
            // Tap counting moved to pointerdown: onClick fires AFTER the
            // navigation reset re-renders the tree, and on device the
            // synthesized clicks proved unreliable mid-transition — the
            // 5-tap panel never opened in build 195. pointerdown is
            // delivered before any of that.
            onPointerDown={onLogoTap}
            onClick={() => reset([{ name: 'home' }])}
            aria-label="ReelIntel — home"
            style={{
              background: 'transparent', border: 'none', padding: 0, cursor: 'pointer',
              display: 'flex', alignItems: 'center', flex: topNav ? '0 0 auto' : 1, minWidth: 0,
              height: chrome.header,
            }}
          >
            <img
              ref={(el) => {
                if (!el && typeof console !== 'undefined') {
                  console.warn('[header] wordmark img element failed to mount — logo will be missing');
                }
              }}
              src={brandAsset('logo_horizontal', `${import.meta.env.BASE_URL}brand/reelintel-horizontal.png`)}
              alt="ReelIntel"
              style={{
                height: Math.round(chrome.header * 0.78), width: 'auto', maxWidth: '100%',
                display: 'block', objectFit: 'contain',
                marginLeft: stack.length > 1 ? 4 : (size === 'phone' ? 12 : 20),
              }}
            />
          </button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, paddingRight: 12, flexShrink: 0 }}>
          {topNav && (
            <button type="button" onClick={() => startCaptureFlow('library')} style={{
              background: T.brass, color: T.oceanDeep, border: 'none',
              padding: '9px 16px', borderRadius: 10, cursor: 'pointer',
              fontFamily: 'inherit', fontSize: 13.5, fontWeight: 800, whiteSpace: 'nowrap',
            }}>
              {/* Library, not camera: a desktop browser has no boat camera
                  to open, and the photo is already on the machine. */}
              Log a catch
            </button>
          )}
          {/* Sync pill: signed-in users get the real status. Signed-out
              users get an honest "Not signed in" affordance that
              opens the sign-in modal. Shown on non-home routes; on
              Home the same feature lives on the header sign-in chip
              below. */}
          {!isHome && (
            <SyncPill
              status={session ? syncStatus : 'signed_out'}
              onClick={() => push({ name: 'settings' })}
            />
          )}
          {/* Home header: sign-in chip when signed-out so a new user
              can move from local-only to synced without hunting for
              it in Settings. Signed-in users don't see it — their
              synced state is implicit + the SyncPill covers status
              on other screens. */}
          {isHome && !session && (
            <button
              onClick={() => setShowSignInModal(true)}
              style={{
                background: 'transparent', color: T.brass,
                border: `1px solid ${T.brass}`,
                padding: '5px 10px', borderRadius: 999,
                fontSize: 12, fontWeight: 800, letterSpacing: 0.8,
                cursor: 'pointer', whiteSpace: 'nowrap',
              }}
            >
              Sign in
            </button>
          )}
          {isHome && (
            <button
              onClick={() => setShowNotifications(true)}
              style={{ background: 'transparent', border: 'none', color: T.parchment, padding: 4, cursor: 'pointer', position: 'relative' }}
              aria-label={inboxUnread > 0 ? `Notifications (${inboxUnread})` : 'Notifications'}
            >
              <Bell size={24} strokeWidth={1.8} />
              {inboxUnread > 0 && (
                <span style={{
                  position: 'absolute', top: -3, right: -4, background: T.brass, color: T.oceanDeep,
                  fontSize: 12, fontWeight: 800, minWidth: 18, height: 18, borderRadius: 9,
                  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 5px',
                  boxShadow: '0 0 10px rgba(25, 212, 242, 0.55)',
                }}>{inboxUnread}</span>
              )}
            </button>
          )}
          <button onClick={() => push({ name: 'settings' })} style={{ background: 'transparent', border: 'none', color: T.parchment, padding: 4, cursor: 'pointer' }} aria-label="Settings">
            <SettingsIcon size={24} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {/* Row two: the menu. Same five destinations as the tab bar, in the
          same order, so the two layouts cannot disagree about what the
          app contains. */}
      {topNav && (
        <nav style={{
          display: 'flex', alignItems: 'center', gap: 2,
          padding: '0 12px 4px 20px', borderTop: `1px solid ${T.cardEdge}66`,
          overflowX: 'auto',
        }}>
          {[
            ['Home',        'home',        () => reset([{ name: 'home' }])],
            ['Logbook',     'logbook',     () => reset([{ name: 'catch_log' }])],
            ['Plan a trip', 'plan',        () => reset([{ name: 'home' }, { name: 'plan' }])],
            ['Regulations', 'regulations', () => reset([{ name: 'regulations' }])],
            ['Fish Quiz',   'quiz',        () => reset([{ name: 'quiz' }])],
          ].map(([label, tab, go]) => {
            const on = activeTab === tab || (tab === 'plan' && screen.name === 'plan');
            return (
              <button key={tab} type="button" onClick={go} style={{
                background: 'transparent', border: 'none', cursor: 'pointer',
                fontFamily: 'inherit', fontSize: 14.5, fontWeight: on ? 800 : 600,
                color: on ? T.brass : T.parchment,
                padding: '10px 14px 8px', whiteSpace: 'nowrap',
                borderBottom: `2px solid ${on ? T.brass : 'transparent'}`,
              }}>{label}</button>
            );
          })}
        </nav>
      )}
      </div>

      {photoDiagOpen && (
        <div style={{
          position: 'fixed', top: 'calc(env(safe-area-inset-top) + 54px)', left: 0, right: 0,
          zIndex: 70, maxHeight: '40vh', overflowY: 'auto',
          background: 'rgba(3,20,38,0.97)', borderBottom: '1px solid #2b5c7a',
          color: '#cfe8f5', padding: '8px 12px',
          fontSize: 11, lineHeight: 1.5,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        }} onClick={() => setPhotoDiagOpen(false)}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            PHOTO DIAGNOSTICS — {photoLog.length} events (tap panel to close)
          </div>
          <div style={{ marginBottom: 6, paddingBottom: 4, borderBottom: '1px solid rgba(255,255,255,0.15)' }}>
            <div style={{ fontWeight: 700 }}>FISH ID MODEL — status: {getModelStatus()}</div>
            {getModelLog().slice(-10).map((l, i) => <div key={i}>{l}</div>)}
          </div>
          {photoLog.length === 0
            ? <div>no photo events yet — if tiles are broken below, the resolver did not run: report this exact state</div>
            : [...photoLog].reverse().map((e, i) => {
                if (typeof e === 'string') return <div key={i}>{e}</div>;
                if (e.kind === 'resolve') {
                  return (
                    <div key={e.id || i} style={{ borderBottom: '1px solid rgba(255,255,255,0.08)', padding: '3px 0' }}>
                      <div>
                        {e.t} {e.species || e.screen || 'photo'}{e.index != null ? ` #${e.index}` : ''} · {e.online === false ? 'OFFLINE' : 'ONLINE'}
                      </div>
                      <div>
                        thumb:{e.statThumb || '-'} orig:{e.statOriginal || '-'} cloud:{e.signedTried ? (e.signedOk ? 'signed' : 'SIGN-FAIL') : (e.cloudPath ? 'skipped' : 'none')} → <b>{e.source}</b>{e.img ? ` · img:${e.img}` : ''}
                      </div>
                    </div>
                  );
                }
                return (
                  <div key={e.id || i} style={{ padding: '2px 0', opacity: 0.9 }}>
                    {e.t} [{e.kind}] {Object.entries(e).filter(([k]) => !['id','t','kind','session','online','native'].includes(k)).map(([k, v]) => `${k}=${v}`).join(' ')}
                  </div>
                );
              })}
        </div>
      )}

      {saveError && (
        <div role="alert" style={{
          position: 'fixed', top: 'env(safe-area-inset-top)', left: 0, right: 0,
          maxWidth: containerMaxWidth(size), margin: '0 auto',
          zIndex: 60,
          background: '#3A0F12', borderBottom: `1px solid ${T.closed}`,
          color: T.parchment, padding: '10px 14px',
          fontSize: 14, lineHeight: 1.45,
          display: 'flex', alignItems: 'flex-start', gap: 10,
        }}>
          <div style={{ flex: 1 }}>
            <strong style={{ color: T.closed }}>
              {saveError === 'quota' ? "Storage is full." : "Couldn't save."}
            </strong>{' '}
            {saveError === 'quota'
              ? 'ReelIntel is out of room on this device. Delete some catches or photos to free space, then try again.'
              : 'Your last change may not have persisted. See Settings → Export backup to download what you have.'}
          </div>
          <button onClick={() => setSaveError(null)} aria-label="Dismiss" style={{
            background: 'transparent', border: 'none', color: T.parchment, cursor: 'pointer', padding: 4,
          }}>✕</button>
        </div>
      )}

      {captureError && (
        <div role="alert" style={{
          position: 'fixed', top: 'env(safe-area-inset-top)', left: 0, right: 0,
          maxWidth: containerMaxWidth(size), margin: '0 auto',
          zIndex: 60,
          background: '#3A0F12', borderBottom: `1px solid ${T.closed}`,
          color: T.parchment, padding: '10px 14px',
          fontSize: 14, lineHeight: 1.45,
          display: 'flex', alignItems: 'flex-start', gap: 10,
        }}>
          <div style={{ flex: 1 }}>
            <strong style={{ color: T.closed }}>
              {captureError.code === 'permission'
                ? 'ReelIntel needs photo access.'
                : "Couldn't open the photo picker."}
            </strong>{' '}
            {captureError.code === 'permission'
              ? 'iOS won’t ask a second time once access is denied — turn it back on in Settings.'
              : `${captureError.message} Check that there's free space on the device.`}
            {captureError.code === 'permission' && (
              <button onClick={async () => {
                const ok = await openAppSettings();
                if (ok) setCaptureError(null);
              }} style={{
                display: 'block', marginTop: 8,
                background: T.brass, color: T.oceanDeep, border: 'none',
                borderRadius: 8, padding: '7px 14px',
                fontSize: 13, fontWeight: 800, cursor: 'pointer',
              }}>
                Open Settings
              </button>
            )}
          </div>
          <button onClick={() => setCaptureError(null)} aria-label="Dismiss" style={{
            background: 'transparent', border: 'none', color: T.parchment, cursor: 'pointer', padding: 4,
          }}>✕</button>
        </div>
      )}

      {/* Scrolling content region — leaves room for the fixed header
          + footer + their respective safe-area insets so nothing sits
          under the tab bar or in the notch. data-scroll-root marks
          it for the route-change scroll-to-top effect. */}
      <div
        ref={scrollRootRef}
        data-scroll-root
        style={{
          paddingTop: 'calc(var(--kyc-header-height) + env(safe-area-inset-top))',
          paddingBottom: 'calc(var(--kyc-footer-height) + var(--kyc-footer-overhang)'
                       + ' + env(safe-area-inset-bottom) + 12px)',
          minHeight: '100vh',
        }}>
        {body}
      </div>

      {/* Toast — quick-log confirmation + stale-quick nag. Fixed at the
          top center over the current viewport, auto-dismisses. */}
      {toast && (
        <div role="status" style={{
          position: 'fixed',
          top: `calc(env(safe-area-inset-top) + var(--kyc-header-height) + 12px)`,
          left: '50%', transform: 'translateX(-50%)',
          background: toast.kind === 'nag' ? T.warn : T.open,
          border: 'none',
          color: T.oceanDeep,
          padding: '10px 16px', borderRadius: 8, fontSize: 15, fontWeight: 800,
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
          zIndex: 200, maxWidth: 'calc(100% - 32px)',
        }}>
          {toast.text}
        </div>
      )}


      {/* Bottom tab bar — fixed to the viewport so it stays put during
          scroll and doesn't leave a white gap under a bounced list
          when iOS overscrolls. Safe-area padding leaves room for the
          home indicator. */}
      {/* Bottom tab bar — 5 slots with a raised center capture action.
          Home | Logbook | [camera] | Regulations | Fish ID. Logbook
          moved to slot 2 and Fish ID to slot 5 per angler feedback —
          Logbook is a more frequent destination than Fish ID. The
          center slot is an unlabeled action (not a tab): it never
          highlights, it always triggers the shared capture flow.
          Padding tightened so the row hugs the bottom safe area. */}
      {!topNav && (
      <div style={{
        position: 'fixed', bottom: 0, left: 0, right: 0,
        maxWidth: containerMaxWidth(size), margin: '0 auto',
        background: T.oceanDeep,
        borderTop: `1px solid ${T.cardEdge}`,
        display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)',
        padding: `${size === 'phone' ? 6 : 10}px 4px 0`,
        paddingBottom: `calc(${size === 'phone' ? 4 : 8}px + env(safe-area-inset-bottom))`,
        zIndex: 50,
      }}>
        <TabBtn size={size} label="Home"        active={activeTab === 'home'}                          onClick={() => reset([{ name: 'home' }])}         icon={<HomeIcon />} />
        <TabBtn size={size} label="Logbook"     active={activeTab === 'logbook'}                        onClick={() => reset([{ name: 'catch_log' }])}    icon={<BookOpen />} />
        <CenterCaptureBtn size={size} onClick={() => startCaptureFlow('camera')} />
        <TabBtn size={size} label="Regulations" active={activeTab === 'regulations'}                    onClick={() => reset([{ name: 'regulations' }])}  icon={<ClipboardList />} />
        {/* Fish Quiz, not Fish ID — identify is the centre button now, and
            two routes to the same screen taught anglers the camera was for
            something else. */}
        <TabBtn size={size} label="Fish Quiz"   active={activeTab === 'quiz'}                          onClick={() => reset([{ name: 'quiz' }])}         icon={<Fish />} />
      </div>
      )}

      {showIntro && (
        <WelcomeIntroModal
          onContinue={() => {
            update({ onboardingIntroSeen: true });
            setShowIntro(false);
            if (!state.disclaimerAcceptedVersion) setShowDisclaimer(true);
            else if (!state.jurisdiction) setShowJur(true);
            else if (!state.onboardingFavoritesComplete) setShowFavorites(true);
            else if (!state.onboardingProfileDone) setShowProfileSetup(true);
          }}
        />
      )}

      {showDisclaimer && (
        <DisclaimerModal
          readOnly={disclaimerReadOnly}
          onClose={() => { setShowDisclaimer(false); setDisclaimerReadOnly(false); }}
          onAccept={() => {
            update({ disclaimerAcceptedVersion: DISCLAIMER_VERSION });
            setShowDisclaimer(false);
            if (!state.jurisdiction) setShowJur(true);
            else if (!state.onboardingFavoritesComplete) setShowFavorites(true);
            else if (!state.onboardingProfileDone) setShowProfileSetup(true);
          }}
        />
      )}

      {showJur && (
        <JurisdictionPickerModal
          current={state.jurisdiction}
          onPick={(id) => {
            update({ jurisdiction: id });
            setShowJur(false);
            if (!state.onboardingFavoritesComplete) setShowFavorites(true);
            else if (!state.onboardingProfileDone) setShowProfileSetup(true);
          }}
          onClose={() => state.jurisdiction && setShowJur(false)}
          canCancel={!!state.jurisdiction}
          onShowBoundary={() => setShowBoundaryInfo(true)}
        />
      )}

      {showAccount && (
        <AccountSetupModal
          initialName={state.anglerName}
          initialEmail={state.anglerEmail}
          allowDismiss
          onDismiss={() => setShowAccount(false)}
          onSave={({ name, email }) => {
            update({ anglerName: name, anglerEmail: email, onboardingAccountComplete: true });
            setShowAccount(false);
            if (!state.onboardingFavoritesComplete) setShowFavorites(true);
          }}
        />
      )}

      {showFavorites && (
        <FavoritePickerModal
          favorites={state.favorites}
          onDone={(picked) => {
            update({ favorites: picked, onboardingFavoritesComplete: true });
            setShowFavorites(false);
            if (!state.onboardingProfileDone) setShowProfileSetup(true);
          }}
          onSkip={() => {
            update({ onboardingFavoritesComplete: true });
            setShowFavorites(false);
            if (!state.onboardingProfileDone) setShowProfileSetup(true);
          }}
        />
      )}

      {showBoundaryInfo && (
        <InfoModal title="State vs. Federal Waters" onClose={() => setShowBoundaryInfo(false)}>
          <p style={{ margin: '0 0 12px', lineHeight: 1.55 }}>
            State waters extend a fixed distance from shore. Beyond that line, you're in federal Gulf waters — and the rules can be different for the same species.
          </p>
          <ul style={{ paddingLeft: 18, margin: 0, lineHeight: 1.7 }}>
            <li><strong>Florida & Texas:</strong> 9 nautical miles.</li>
            <li><strong>Alabama, Mississippi, Louisiana:</strong> 3 nautical miles.</li>
          </ul>
          <p style={{ marginTop: 12, lineHeight: 1.55, color: T.inkMute, fontSize: 15 }}>
            If your trip crosses the line, rules in effect depend on where the fish was caught — not where you're heading.
          </p>
        </InfoModal>
      )}

      {showProfileSetup && (
        <FishingProfileSetupModal
          initial={{
            anglerIsCaptain:   state.anglerIsCaptain,
            anglerFisherType:  state.anglerFisherType,
            anglerExperience:  state.anglerExperience,
            anglerTripFreq:    state.anglerTripFreq,
          }}
          fields={PROFILE_FIELDS}
          hasCommercialCaveat
          onDone={(values) => {
            update({
              ...values,
              onboardingProfileDone: true,
              anglerProfileCompletedAt: new Date().toISOString(),
            });
            setShowProfileSetup(false);
          }}
          onSkip={() => {
            // Skipped counts as "done" so we don't nag them next launch.
            // They can still fill in fields later in Settings.
            update({ onboardingProfileDone: true });
            setShowProfileSetup(false);
          }}
        />
      )}

      {keepFor && <KeepConfirmModal species={keepFor} onClose={() => setKeepFor(null)} />}

      <NotificationsDrawer
        open={showNotifications}
        onClose={() => setShowNotifications(false)}
        jurisdictionId={jurisdiction?.id || null}
        favorites={state?.favorites || null}
      />

      {/* User-triggered sign in / sign up from Home header + SyncPill.
          Onboarding also opens SignInModal earlier (via the
          onboarding chain around line 350), but that flow is a
          modal-in-modal path with different wrapper chrome. */}
      {showSignInModal && !session && (
        <div
          onClick={() => setShowSignInModal(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 500,
            background: 'rgba(3, 27, 51, 0.78)', backdropFilter: 'blur(6px)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
          }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{
              width: '100%', maxWidth: 400,
              background: T.card, border: `1px solid ${T.cardEdge}`, borderRadius: 16,
              padding: '24px 22px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
              <div style={{ fontSize: 23, fontWeight: 800, color: T.ink }}>Sign in</div>
              <button
                onClick={() => setShowSignInModal(false)}
                style={{ background: 'transparent', border: 'none', color: T.inkMute, fontSize: 14, cursor: 'pointer' }}
              >
                Close
              </button>
            </div>
            <p style={{ fontSize: 15, color: T.inkSoft, lineHeight: 1.5, margin: '0 0 14px' }}>
              Keeps your catches, PBs, and starred species backed up and synced across your devices. Sign out anytime — your local log stays.
            </p>
            <SignInModal
              initialEmail={state.anglerEmail || ''}
              initialMode="signin"
              onClose={() => setShowSignInModal(false)}
              onSignIn={async ({ email, password }) => {
                const res = await signInWithPassword({ email, password });
                if (res?.ok) { update({ anglerEmail: email }); setShowSignInModal(false); }
                return res;
              }}
              onSignUp={async ({ email, password }) => {
                const res = await signUp({ email, password });
                if (res?.ok) { update({ anglerEmail: email }); setShowSignInModal(false); }
                return res;
              }}
              onResetPassword={async ({ email }) => {
                const res = await resetPassword({ email });
                if (res?.ok) update({ anglerEmail: email });
                return res;
              }}
            />
          </div>
        </div>
      )}

      {/* Sign in with Apple — DELIBERATELY NOT WIRED.
          To enable in a future pass:
            1. iOS entitlement: com.apple.developer.applesignin in
               ios/App/App/App.entitlements.
            2. App Store Connect: enable "Sign In with Apple" on the
               com.reelintel.app bundle identifier.
            3. Supabase Auth → Providers → Apple: enable with Team ID +
               Services ID + Key.
            4. Add @capacitor-community/apple-sign-in as a dep and
               call SignInWithApple.authorize({...}) → then
               supabase.auth.signInWithIdToken({ provider: 'apple',
               token, nonce }).
          The plugin was previously installed and unwired — it stayed
          idle in the bundle and emitted AuthorizationError 1000 when
          native code tried to reach its handler. Removed from
          package.json to eliminate the auto-attempt. */}
    </div>
    </ScreenSizeContext.Provider>
  );
}

const TAB_ACTIVE   = '#5ecdf2';
const TAB_INACTIVE = '#8494a8';

function TabBtn({ label, active, onClick, icon, size = 'phone' }) {
  const iconSize  = size === 'phone' ? 23 : size === 'tablet' ? 26 : 28;
  const labelSize = size === 'phone' ? 11 : size === 'tablet' ? 13 : 14;
  const gap       = size === 'phone' ? 5 : 7;
  const color = active ? TAB_ACTIVE : TAB_INACTIVE;
  const scaledIcon = React.isValidElement(icon)
    ? React.cloneElement(icon, { size: iconSize, strokeWidth: 2 })
    : icon;
  return (
    <button onClick={onClick} style={{
      background: 'transparent', border: 'none', color,
      padding: '4px 0', cursor: 'pointer', display: 'flex', flexDirection: 'column',
      alignItems: 'center', gap, fontSize: labelSize, fontWeight: active ? 700 : 600,
      letterSpacing: 0.2,
      minWidth: 0,
    }}>
      <span style={{ color }}>{scaledIcon}</span>
      <span style={{ whiteSpace: 'nowrap' }}>{label}</span>
    </button>
  );
}

/* Center capture action — an action slot in the tab bar, not a tab.
   56px filled circle in the brand light-blue, seated in a 64px socket
   colored like the tab-bar itself so it reads as raised through the
   top edge. No labels, no active state; always triggers the shared
   capture flow. */
function CenterCaptureBtn({ onClick, size = 'phone' }) {
  const socket = size === 'phone' ? 64 : 72;
  const btn    = size === 'phone' ? 56 : 64;
  const icon   = size === 'phone' ? 28 : 32;
  return (
    <div style={{
      position: 'relative', display: 'flex', justifyContent: 'center',
      alignItems: 'flex-start',
    }}>
      <div style={{
        position: 'absolute',
        top: -(socket / 2 + 4),
        left: '50%', transform: 'translateX(-50%)',
        width: socket, height: socket, borderRadius: '50%',
        background: T.oceanDeep,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        pointerEvents: 'none',
      }}>
        <button onClick={onClick} aria-label="Log a catch" style={{
          width: btn, height: btn, borderRadius: '50%',
          background: '#5ecdf2', border: 'none',
          color: '#062330', cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          pointerEvents: 'auto',
        }}>
          <Camera size={icon} strokeWidth={2.2} />
        </button>
      </div>
      {/* Labelled like its neighbours. The raised circle is where Fish ID
          actually lives — the camera IS the identify flow — and an
          unlabelled button next to four labelled ones reads as "some
          other thing", which is why Fish ID also had a tab of its own. */}
      <span style={{
        /* The circle rises out of the bar, so this label starts higher
           than the four beside it and sat tighter under its icon. Four
           more pixels put the gap under the camera in line with the
           gap under Home and Logbook. */
        marginTop: size === 'phone' ? 30 : 34,
        fontSize: size === 'phone' ? 11 : size === 'tablet' ? 13 : 14,
        fontWeight: 600, color: TAB_INACTIVE, whiteSpace: 'nowrap',
        letterSpacing: 0.2,
      }}>Fish ID</span>
    </div>
  );
}
