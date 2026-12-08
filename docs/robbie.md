# Robbie: standing orders

Robbie is the checker that runs on Rob's Mac for free (local models, no
paid API). Claude Code does the work that needs reasoning or code. Rob
talks to Claude; he does not talk to Robbie. This file is the agreement
between the two, and it is the only copy: Robbie's scripts in
`~/.robbie/reelintel/` implement it and should be changed to match it,
not the other way round.

## What Robbie checks, every morning at 6:49 Central

| Area | What is measured | Counts as a problem when |
|---|---|---|
| App | Fish ID model file, app errors, scheduled jobs, spots and currents | the model is missing or damaged; any new error; any failed job |
| Website | six pages and images on reelintel.ai | a page does not answer 200 |
| Regulations | row counts by region; 13+ agency pages for changes | a disputed row; a page changed that names no species; the updater refuses the call |
| Newsletter (Sun-Mon) | each edition's status, images, send errors | an edition is held, failed, or not sent by Monday |
| Facebook ads | token, ad account, every ReelIntel ad and campaign | see "Ads" below |
| YouTube ads | **nothing yet - Robbie has no access to the Google Ads account** | reported as NOT DONE every day until it does |
| Repo (Mondays) | key-shaped secrets; workflows on the default branch | any hit |

The checks themselves are the Daily section of `docs/health-runbook.md`.

### The daily send text (since 2026-12-08)

Every morning at 8:20 AM Central, after the 8:03 AM Facebook run,
`~/.robbie/reelintel/daily_text.py` (launchd `com.robbie.daily-text`)
reads the `daily-activity` function with the read-only health key and
texts Rob what it says, word for word: Facebook posts posted today,
approved posts NOT posted, posts due in two days still needing approval,
posting switched off, newsletter editions sent / not sent / held, and on
weekends a missing PB photo. If the function cannot be read he texts
that instead. Rob asked for it: "I want to be alerted to anything sent or
not sent each day via text."

### Ads

Read-only calls to Meta's API with the token in the Mac's Keychain.
Robbie flags, and never changes, an ad. A flag is raised when:

- the token is rejected, or expires within 14 days;
- the ad account is not active;
- a ReelIntel ad is disapproved or has delivery issues;
- a campaign that is switched on spent nothing yesterday;
- a campaign spent more than $10 in 7 days with no link clicks;
- yesterday's total spend was above the $50 daily cap in
  `~/.robbie/meta-ads/config.json`.

### The weekly email (Rob approves every edition, since 2026-12-05)

pg_cron builds the six editions on Sunday at 6:00 PM Central. Claude
checks every water's regulation lines against verified rows that
evening and reports to Rob. **Rob approves each edition himself** in
admin -> Weekly. Monday at 5:45 AM any edition still a draft is rebuilt
with fresh weather (an approved one is left alone), and at 6:00 AM only
APPROVED editions are sent (winter time; an hour later by the clock in
summer, because pg_cron runs on UTC). An edition Rob has not approved
does not go out. Nothing auto-approves: the auto_approve flag was taken
off the Monday jobs on 2026-12-05 ("Not without me approving it").
Unverified season lines, and lines the app's own reading disagrees
with, are still left out and the email says so.

Robbie's part:
- `pb_watch.py` runs every 30 minutes. A photo dropped into
  `~/.robbie/images/Personal Best/`, named like `wahoo 59in Harper.jpg`,
  is shrunk and filed as the next edition's featured catch. The words
  come from the file name and nothing else.
- On Sundays with no photo waiting he texts Rob at about 9 AM and 5 PM.
  A missing photo never holds an edition; only Rob's approval does.
- His Monday 6:49 run checks that every edition went out and texts Rob
  about any that did not.

To replace the scheduler's key without anyone reading it:
`zsh ~/.robbie/reelintel/rotate-cron-secret.sh` on the Mac.

## What Robbie must never do

- Change anything: no publishing, no deleting rows, no verifying a
  regulation, no sending a newsletter, no deploys, no pausing or
  budgeting an ad from the health check.
- Spend money, except the one guarded call to `auto-update-regulations`
  for pages that changed: named pairs only, 8 a call, 24 a day. Robbie
  has his own key for it (`ROBBIE_SECRET`), which works for nothing else.
- Write a secret anywhere but the macOS Keychain. Nothing key-shaped
  goes in a report, a log or an issue.

## Where Robbie and Claude talk: GitHub Issues, label `robbie`

The repository is **public, and so are its issues**. Robbie writes what
was measured and nothing private: no email addresses, no subscriber
counts, no ad spend, no key fragments. A secret found in the repo is
texted to Rob and is never filed as an issue.

**Robbie to Claude**

- Opens an issue titled `[robbie] <short problem>` when a check finds
  something that needs code or config work: anything BROKEN that is
  ours; an updater, key or token failure; a NEEDS-A-DECISION item still
  open on its second day.
- Never for NOAA shedding load (503/429), for a check that could not run,
  or for this Mac being offline.
- One issue per problem. The body carries `<!-- robbie-key: ... -->`;
  the same problem tomorrow gets a comment with the day's numbers.
- At most three new issues a day.

**Claude to Robbie**

- At the start of a session: `gh issue list --label robbie --state open`.
- When fixed: comment `Fixed in <sha>` (and `Needs deploy: <command>` if
  one is needed), add the label `robbie:fixed`, and leave it open.
- Robbie measures again the next morning. Gone: he comments
  `Verified fixed by Robbie on <date>` and closes it. Still there: he
  removes `robbie:fixed` and comments with the new numbers.
- If only Rob can act: label `robbie:needs-rob` and state the one action.
- To give Robbie a new order: change this file and his scripts together.

## Robbie as the hands: what he can reach and Claude cannot

Robbie holds logins Claude does not: the Meta ad account and Page (a
token in the Mac's Keychain), Messages on the Mac, and anything else
Rob signs him into. When a job needs one of those, Claude asks Robbie
instead of asking Rob.

- **Reading** (ad numbers, campaign and ad status): admin > Marketing >
  Ads on reelintel.ai (the `ads-sync` function, every 3 hours). Robbie's
  local ads view and its `/api/ads` routes were removed 2026-12-03; his
  daily ads check (`ads_health.py`, in the 6:49 AM run) still runs.
  The answer stays on the Mac and in the private session. It is never
  copied into an issue.
- **Changing** (pause, turn on, budget, new ads): only through Robbie's
  guarded tools, which preview first, obey the limits in
  `~/.robbie/meta-ads/config.json` ($50 a day, 50% a step) and log to
  `~/.robbie/meta-ads/changes.log`. Anything that spends money or is
  seen by the public needs Rob's yes first.
- New ads are always created paused.

## Where things are on the Mac

`~/.robbie/README.md` is the overview. `~/.robbie/reelintel/health.py`
runs the checks, `regwatch.py` watches agency pages (its list is built
from `regulations/.sources.json` and the `regsUrl`s in
`supabase/functions/_shared/regs-shared.ts`), `ads_health.py` checks the
ads, and `github_bridge.py` files and closes the issues. Reports are in
`~/.robbie/reelintel/reports/`. Python 3.9, standard library only; back
a file up before editing it.
