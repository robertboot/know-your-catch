# Scheduled jobs (pg_cron), as live on 2026-12-08

The jobs live only in the database. This is the list, so nobody re-runs
an old setup file: the Thursday-newsletter, Thursday/Friday send-sweep,
Thursday auto-unblock and daily-health-email setup files were deleted on
2026-12-08 because running them would bring back schedules that are gone.
Commands carry the cron secret and are not copied here; read them with
`select jobname, schedule, active from cron.job order by 1;`.

Times are UTC (Central is UTC-6 in winter, UTC-5 in summer).

| Job | Schedule (UTC) | What it does |
|---|---|---|
| publish-posts-daily | 3 14 * * * | Posts APPROVED content-calendar posts due today to Facebook (8:03 AM CT). Never switch off without Rob's OK. |
| reply-comments-daily | 10 14 * * * | Auto-replies to SIMPLE Facebook comments on both Pages (thanks, congrats, emojis); questions are left for Rob (8:10 AM CT) |
| ads-sync | 27 */3 * * * | Ad spend and post stats into admin > Marketing > Ads |
| find-hotspots-nightly | */10 * * * * | Suggested spots and currents, one region per run |
| refresh-ocean-maps | 42 */6 * * * | Gulf chlorophyll / sea-temp pictures, temperature lines |
| refresh-ocean-wide | 52 */6 * * * | Whole-area sea-temp grid and chlorophyll |
| regs-auto-update-hourly | 17 6,18 * * * | Regulation updater (twice a day despite the name) |
| scan-regulation-alerts-daily | 23 13 * * * | Regulation alert scan |
| weekly-report-generate-<water> x6 | 0-5 0 * * 1 | Newsletter drafts, Sunday 6 PM CT |
| draft-season-posts | 0 1 * * 1 | Drafts Monday's "This week on the water" (ReelIntel) and Tuesday's (Harper) from the newsletter's verified season changes, Sunday 7 PM CT. Drafts only. |
| weekly-report-monday-<water> x6 | 45-50 11 * * 1 | Rebuild drafts still unapproved, Monday 5:45 AM CT. No auto-approve. |
| weekly-report-send-monday | 0 12 * * 1 | Sends APPROVED editions only, Monday 6 AM CT |

Not a database job: Robbie's launchd jobs on Rob's Mac (docs/robbie.md),
and the chl-composite GitHub workflow (.github/workflows/chl-composite.yml).
