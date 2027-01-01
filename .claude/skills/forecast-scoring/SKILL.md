---
name: forecast-scoring
description: Tune the Fishability score / grade or add a metric row to the forecast matrix. Use when changing scoring thresholds, colours, safe-boating bands, or the hourly/10-day grid.
---

# Fishability scoring & forecast matrix

Scoring lives in `src/fishability-core.js` (no imports; the weekly email
edge function imports it too, so app and email grade identically).
Colours and the rest live in `src/forecast-extras.js`, which re-exports the core. The forecast UI
(`WeatherForecastScreen`, `HomeConditions`) and the shared grid
(`ForecastMatrix`) consume it.

## Scoring model (forecast-extras.js)
- `subScores(h)` → `{ wind, seas, period }`, each 0–100. **Wind is in knots** and
  **factors gusts** (`wind*0.65 + gust*0.35`); full marks ≤4 kt, zero at 25 kt
  (tightened 2026-12-29 so an A is exceptional). Period is context-aware: short
  period on calm seas (≤2.5 ft) is fine; only penalized when seas are up.
- `fishabilityHour(h)` weights wind 0.42 / seas 0.36 / period 0.22, then a ±5
  solunar `bite` nudge. **Weighted toward caution** to match Windy's read.
- `fishabilityColor(score)` = continuous ramp (`FISH_STOPS`); `fishabilityGrade`
  = A+…F. Keep the legend gradient in `screens1.jsx` in sync with `FISH_STOPS`.
- Safe-boating bands for the "Why?" scales: `WIND_BANDS` (kt), `WAVE_BANDS` (ft),
  `PERIOD_BANDS` (s) in `screens1.jsx` — Beaufort + NWS small-craft advisory.

To make it more/less cautious: shift `subScores` curves, the weights, and the
`FISH_STOPS`/`WIND_STOPS` colour thresholds together. Validate against a Windy
screenshot for the same spot/time.

## Adding a metric row
`ForecastMatrix` is ONE component used by both the 24-hour and 10-day tabs — edit
the shared `ROWS` array so both stay identical (the only difference is the time
axis). Every column object (hourly item OR 6-hour block) must carry the same
field names; if you add a field, also add it to `sixHourBlocks` aggregation in
`forecast-extras.js`. Use `bg` for a heat-fill (auto-blended into neighbours) or
`render` for custom cells (bite boxes, wave silhouette).

## Data must stay fresh
`HomeConditions` and `WeatherForecastScreen` refetch every 15 min and on app
foreground (visibilitychange). Both grade the **current** conditions from the
live `current` + marine-current readings so Home and the forecast hero match.
Keep that alignment if you touch either fetch.

## Units
Wind is **knots** app-wide (forecast fetches `wind_speed_unit=kn`). Catch-log
weather still stores mph internally but displays converted to kt.

## Fishability answers a different question from Trip Planning

Fishability says whether you can GO. [[trip-planning-engine]] says where to
point the boat once you are going. Keep weather out of the habitat score
and habitat out of the weather score: a day with one ugly stretch is not
unfishable water, and calm water over flat mud is not a spot.

## LOCKED (Rob, 2026-12-29): never err calm
"People's lives are at stake. If they go out thinking it's calmer than it
is we could be liable." Pinned by `scripts/fishability-test/run.mjs`
(runs in ship.sh); a change that makes these kinder fails the ship:
- Windy's own numbers for Orange Beach Dec 29/30/31 grade ≤ C+ / C- / B-.
- **Read the weather on the water.** Every forecast fetch goes through
  `waterPoint()` (src/water-point.js): ~10 nm out over open water from the
  pin. A town pin sits on land and reads the wind several knots light.
  The email uses fixed offshore `wx` points per water.
- **Wind takes the windier model** each hour (RRFS vs best_match,
  `mergeModelHourly`).
- History: Dec 4 the day strip read 20 nm off Dauphin Island; Dec 10 it was
  moved to the beach pin to "match Home". That was the wrong direction —
  Home should have moved offshore. Matching is done by moving both to the
  water, never by moving the offshore one in.
Loosening any of this is Rob's decision, not a tuning tweak.
