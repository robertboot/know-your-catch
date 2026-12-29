/* ============================================================
   Fishability core - the ONE copy of the "should I go?" score.
   ============================================================
   No imports, no DOM, no network, so the app (via forecast-extras.js)
   and the weekly email edge function (Deno, imports this file straight
   from src/) grade with the same sums. The email used to carry its own
   copy, and it had already drifted: no chop estimate, an older period
   curve. Change the score here and both move together. */

/* ---- fishability scoring -------------------------------------------
   Turns raw conditions into a 0–100 "should I go?" score weighted for
   catching fish AND a comfortable ride. Sub-scores are exposed so the
   "Why this score?" breakdown can show what helped or hurt. */

export const clamp01 = (x) => Math.max(0, Math.min(1, x));

// Each sub-score 0–100. Missing marine data falls back gracefully.
// Wind is in knots (the app's marine unit). Calibrated against typical
// Gulf days: small seas with a short period are calm and fishable, so
// period only bites hard when the seas are also up (steep chop).
/* The sea the WIND is making, right here, right now.
 *
 * The wave model carries one significant height for the cell, and it is
 * a smoothed, hourly, ~8 km number: it is good at swell and slow to
 * notice a breeze that got up an hour ago. An angler does not feel the
 * mean of a grid cell, he feels the chop — and on this coast a morning
 * can be rated on a 1 ft swell while 15 kt of onshore wind is standing
 * up two feet of square water on top of it.
 *
 * JONSWAP fetch-limited growth is the standard answer to "how big a sea
 * does this wind build over this much water". Fetch is the one unknown;
 * 20 nm is the honest default for fishing out of a Gulf pass — it is
 * roughly the run to the first decent bottom, and it is deliberately not
 * the open-ocean figure, which would overstate everything inshore.
 *
 * Returns { ft, s } — significant height and peak period of the WIND
 * sea alone, not the total.
 */
export function windSeaFromWind(windKt, fetchNm = 20) {
  const g = 9.81;
  const U = (Number(windKt) || 0) * 0.514444;     // kt → m/s
  const F = (Number(fetchNm) || 0) * 1852;        // nm → m
  if (U <= 0 || F <= 0) return { ft: 0, s: 0 };
  const fHat = (g * F) / (U * U);                 // dimensionless fetch
  const eHat = 1.6e-7 * fHat;                     // dimensionless energy
  const E = eHat * Math.pow(U, 4) / (g * g);
  return {
    ft: 4 * Math.sqrt(E) * 3.28084,
    s: 0.286 * Math.pow(fHat, 0.33) * U / g,
  };
}

export function subScores(h) {
  // Wind (kt): factor GUSTS in — gusty air is less safe/comfortable than
  // the sustained number alone, so blend the two. Full marks at 4 kt or
  // less, zero by 25 kt.
  //
  // Tightened 2026-12-29 (Rob: "An A needs to be an exceptional day. I
  // want to follow Windy closer."). It was 28/22: 11 kt gusting 16 on a
  // 0.7 ft sea scored a B while Windy painted it amber-red. Checked
  // against Windy for Orange Beach, Dec 29-31: those days now grade C+,
  // C- and B-, and an A needs about 6 kt or less with light gusts and
  // seas under a foot.
  let wind = null;
  if (h.wind != null) {
    const eff = h.gust != null ? h.wind * 0.65 + h.gust * 0.35 : h.wind;
    wind = Math.round(clamp01((25 - eff) / 21) * 100);
  }
  /* What the sea actually IS, which is not always what the wave model
     says. Two better answers than the total height, in order:

       1. The model's own wind-wave split, when the fetch asked for it
          (wind_wave_height / wind_wave_period). That is the chop,
          measured, separated from the swell underneath it.
       2. Failing that, the sea this wind implies over a 20 nm fetch.

     Whichever is WORSE than the modelled total wins, and only when it is
     worse — this can take a day down, never lift one. A grid-cell mean
     that says 1 ft while 15 kt is blowing is the case this exists for;
     it was rating mornings A that anglers would call a C. */
  let waveFt = h.waveFt, periodS = h.periodS;
  let chop = null;
  if (h.windWaveFt != null && h.windWaveFt > 0) {
    // Measured split — trust it as given.
    chop = { ft: h.windWaveFt, s: h.windWavePeriodS || null };
  } else if (h.wind != null && h.wind > 10) {
    /* Estimated. Ramped in from 10 kt rather than switched on, because
       below that the chop is ripple: a first cut applied the full
       estimate from 8 kt and dropped an 8-kt morning on a 2 ft nine-
       second swell from A- to F, which is not a day any angler would
       call unfishable. By 18 kt the estimate counts in full. */
    const ramp = Math.max(0, Math.min(1, (h.wind - 10) / 8));
    const est = windSeaFromWind(h.wind, h.fetchNm);
    chop = { ft: est.ft * ramp, s: est.s };
  }
  if (chop && chop.ft > 0.2) {
    /* Seas add as energy, not as heights: a 1 ft swell under a 2 ft chop
       is a 2.2 ft sea, never a 3 ft one.

       When the wind wave came from the API the total ALREADY contains
       it, so the swell underneath is what is left after taking the chop
       back out — adding the two again counted the chop twice and turned
       a 2.2 ft sea into 3 ft. With an estimate there is nothing to take
       out: the model never saw that chop, which is the whole point. */
    const measured = h.windWaveFt != null && h.windWaveFt > 0;
    const total = h.waveFt ?? 0;
    const sw = measured
      ? Math.sqrt(Math.max(0, total * total - chop.ft * chop.ft))
      : total;
    const combined = Math.sqrt(sw * sw + chop.ft * chop.ft);
    if (waveFt == null || combined > waveFt) {
      waveFt = combined;
      /* Energy-weighted period, not the shorter of the two. Taking the
         minimum let a one-foot chop impose its three seconds on a sea
         that is mostly long swell, which reads as a square ride when it
         is a gentle one. */
      if (chop.s) {
        const tw = h.swellPeriodS ?? h.periodS ?? chop.s;
        periodS = Math.sqrt((sw * sw * tw * tw + chop.ft * chop.ft * chop.s * chop.s)
                            / (sw * sw + chop.ft * chop.ft));
      }
    }
  }

  // Steepness is the one number both sea terms below are really asking
  // about: deep-water wave length is 5.12*T^2 ft, so the same 3 ft is a
  // gentle roll at 7 s and a square wall at 3 s. ~0.010 is a lazy swell,
  // ~0.045 is the wall.
  const steepness = (waveFt != null && periodS != null && periodS > 0)
    ? waveFt / (5.12 * periodS * periodS)
    : null;

  let seas = null;
  if (waveFt != null) {
    // Judge height against steepness, then run the existing curve on the
    // adjusted number. Clamped both ends so a long swell can never shrink
    // a genuinely big sea to nothing.
    const factor = steepness == null ? 1
      : Math.max(0.8, Math.min(1.8, Math.pow(steepness / 0.018, 0.4)));
    seas = Math.round(clamp01((6 - waveFt * factor) / 5) * 100);
  }

  // Wave period, judged against the sea it carries. A period is only
  // "short" relative to its own height: 4 s under 1 ft is a ripple, 4 s
  // under 2.3 ft is the square, slapping chop you cannot drive through.
  // The old version scored both of those 81, because all it asked was
  // whether the sea was under 2.5 ft — and that test was a cliff:
  // 2.5 ft at 4 s scored 81 while 2.6 ft at 4 s scored 20, so one inch
  // of swell moved a day two grades. Steepness answers both questions at
  // once and is continuous.
  let period = null;
  if (steepness != null) {
    period = Math.round(clamp01((0.045 - steepness) / 0.035) * 100);
  } else if (periodS != null) {
    // No height to judge it against — fall back to the raw interval.
    period = Math.round(clamp01((periodS - 3) / 5) * 100);
  }
  return { wind, seas, period, waveFt, periodS };
}

/* Severe-weather ceiling, keyed on WMO weather codes (Open-Meteo).
   This is a CAP, not another weighted term, on purpose: lightning is a
   go/no-go call. If it were a weighted factor, 8 kt of wind and flat
   seas would average a thunderstorm morning back up to an A — which is
   exactly the bug this fixes. Applied AFTER the weights and the bite
   nudge so nothing can dilute it. */
export function weatherCapInfo(code) {
  if (code == null) return null;
  if (code === 95 || code === 96 || code === 99) return { cap: 35, reason: 'Thunderstorms' };        // hard F
  if (code === 82) return { cap: 62, reason: 'Violent rain showers' };                               // D-
  if (code === 65 || code === 67) return { cap: 62, reason: 'Heavy rain' };                          // D-
  if (code === 81 || code === 63) return { cap: 74, reason: 'Moderate rain' };                       // C
  if (code === 55 || code === 57) return { cap: 74, reason: 'Heavy drizzle' };                       // C
  return null;
}

export function fishabilityHour(h) {
  const s = subScores(h);
  // Wind is weighted highest — it's the safety driver — then wave height,
  // then period. Renormalized over whatever data is present.
  const terms = [];
  if (s.wind != null)   terms.push([s.wind, 0.42]);
  if (s.seas != null)   terms.push([s.seas, 0.36]);
  if (s.period != null) terms.push([s.period, 0.22]);
  let score;
  if (terms.length) {
    const wsum = terms.reduce((a, [, w]) => a + w, 0);
    score = terms.reduce((a, [v, w]) => a + v * w, 0) / wsum;
  } else {
    score = 50; // no marine data → neutral, let bite nudge it
  }
  // Small solunar nudge only — the three factors dominate (±5).
  if (h.bite != null) score = score * 0.9 + h.bite * 0.1;
  // Severe-weather ceiling last — see weatherCapInfo for why it's a cap.
  const wc = weatherCapInfo(h.weatherCode);
  if (wc) score = Math.min(score, wc.cap);
  return Math.round(Math.max(0, Math.min(100, score)));
}


// Letter grade with +/- (school-style) — everyone reads A/B/C/D/F instantly.
export function fishabilityGrade(score) {
  if (score == null) return '—';
  const s = Math.max(0, Math.min(100, score));
  if (s >= 97) return 'A+'; if (s >= 93) return 'A'; if (s >= 90) return 'A-';
  if (s >= 87) return 'B+'; if (s >= 83) return 'B'; if (s >= 80) return 'B-';
  if (s >= 77) return 'C+'; if (s >= 73) return 'C'; if (s >= 70) return 'C-';
  if (s >= 67) return 'D+'; if (s >= 63) return 'D'; if (s >= 60) return 'D-';
  return 'F';
}

/* One grade for a whole day, from its daylight hours — the reduction the
   weekly email and the admin Trip Planning grid already use: the mean of
   the hourly scores, pulled down by the worst one (0.6 / 0.4), so one
   blown-out afternoon cannot average away into a good-looking day.

   Hourly, not daily maxima. The day strips used to grade the day's top
   wind (often overnight), a gust guessed at 1.3x that, and the biggest
   sea of the 24 hours — so a day whose fishable hours were an A could
   show a D+ beside a "Best window 7am-5pm · A" line. And they passed the
   weather code as `code`, which fishabilityHour does not read, so a
   thunderstorm day was never capped.

   `hours` are fishabilityHour inputs plus `when` (ms) and `isDaylight`.
   Pass `fromMs` to grade only what is still ahead (today, mid-day).
   Returns null when no daylight hour is left to grade. */
export function dayScore(hours, fromMs = null) {
  const scores = (hours || [])
    .filter(h => h.isDaylight && (fromMs == null || h.when + 3600000 > fromMs))
    .map(fishabilityHour)
    .filter(x => x != null);
  if (!scores.length) return null;
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  return Math.round(0.6 * mean + 0.4 * Math.min(...scores));
}
