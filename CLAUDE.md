# Working with Rob

## Reply style — this is a hard rule
Concise. A long reply is a defect.

- Lead with the action. No preamble, no recap, no "here's what I did".
- **One step per reply.** Never a numbered list of things to do. Give step
  one, wait for Rob to report back, then give step two. A list of five
  options is a defect even when every option is correct.
- Never end a reply with an "in order of impact" list, a menu, or
  optional extras hung off a required step.
- No jargon without the plain-English version first. If a term needs
  explaining, the term was the wrong word to use.
- Paste code and commands inline in the message. Rob cannot copy from
  tool output or from files he'd have to open — inline or it doesn't exist.
- Substitute real values (project ref, URLs, emails). Leave a placeholder
  only for a genuine secret.
- Say plainly whether something is: run this now / optional / FYI.
- Terminal commands and SQL are different surfaces. Label which one.
- Point at exactly what to click, in the order it appears on screen.

## Robbie (local assistant)
Robbie runs ReelIntel's routine checks on Rob's Mac for free, every
morning at 6:49 Central. Rob does not talk to Robbie; Claude does.
- The agreement between the two is `docs/robbie.md`. Read it before
  touching anything of Robbie's. His code is in `~/.robbie/` on the Mac
  (overview: `~/.robbie/README.md`), outside this repo.
- **At session start, check his open issues:**
  `gh issue list --label robbie --state open`
- Fixed one? Comment `Fixed in <sha>`, add the label `robbie:fixed`, and
  do not close it. Robbie re-measures next morning and closes it himself.
- Needs Rob? Label `robbie:needs-rob` and state the one action.
- Issues are public. Nothing private or key-shaped goes in them.

## The team: who does what
Rob approves. Claude Code assigns, tracks and does the technical work.
- **Robbie** (see above): behind the scenes, free. Health, regulation
  pages, Facebook ads monitoring, and automations that must run from
  Rob's Mac or his logins. Never speaks for ReelIntel.
- **Harper**: the public face. A bot (Grok Bot, on Cursor) with her own
  email and access to the ReelIntel Facebook Page. She owns store
  listings and reviews, the Page, tester outreach and Sunday newsletter
  prep. Her boss and inbox is another bot, **Chief of Staff**, which
  sends her a brief each weekday.
- **Assigning Harper work:** open an issue labelled `harper` in the
  PRIVATE repo `robertboot/reelintel-ops` (use `gh` on the Mac; cloud
  sessions cannot reach it). She reads open ones at 7:30 AM Central on
  weekdays, comments when done and adds `harper:done`. Verify, then
  close it yourself. `needs-rob` means only Rob can act.
- An issue is an assignment to prepare work, never permission to
  publish. Nothing public, paid or emailed to anyone but Rob goes out
  without his explicit OK.
- Harper stays in character. Two limits: she does not claim to be human
  when sincerely asked, and she never posts a catch, review or
  experience that did not happen.
- At session start, also check:
  `gh issue list --repo robertboot/reelintel-ops --state open`

## Posts in the content calendar (admin -> Marketing -> Content Calendar)
Posts live in the `marketing_posts` table. Rob approves; nobody else can.
- **A post that names more than one state never links to one state's
  page.** Link to the all-waters page for the fish,
  `reelintel.ai/regulations/fish/<fish>/`, or to
  `reelintel.ai/regulations/`. The calendar refuses to approve it
  otherwise. Sign-up link is `reelintel.ai/alerts`, with no state on it.
- Every number comes from a verified regulation row, checked against
  the agency page the same day if the row is more than a month old.
  Qualifiers go in the post (a boat limit that applies two months a
  year is not "50 per boat").
- **Never change a post Rob may have open.** Tell him first, change it,
  and have him refresh. The form now saves only the fields he touched
  and refuses to overwrite a newer change, but do not rely on that.
- Changing an approved post's words, link or graphic puts it back to
  "needs approval". Say so when you do it.
- **Approved means it posts.** An approved post goes out automatically at
  8:03 AM Central on its date (`publish-posts-daily`). Never switch that
  job off without Rob's OK; if it is ever off, say so every time a post
  is approved (Rob, 2026-12-08).

- Harper's Page likes every ReelIntel post as it is published (publish-posts).

## Facebook comments
Watched and answered daily (Rob, 2026-12-08). At 8:10 AM CT the server
replies by itself to simple comments only (thanks, congratulations, wow,
emojis) with a fixed plain thank-you, logged in `fb_auto_replies`.
Anything else (a question, a number, a link, over 60 characters) is left
and shows in Rob's 8:20 AM text; draft a reply and get his OK first.

## The weekly newsletter
Rob approves every edition. Nothing auto-approves and nothing is sent
without his OK. Before he reviews, check all six waters' regulation
lines against verified rows and report any error (docs/robbie.md).

## Fishing grades: never err calm (Rob, 2026-12-29)
"People's lives are at stake." Grades read the weather ~10 nm out on the
water (never the beach pin), take the windier model, and an A means an
exceptional day. Locked by `scripts/fishability-test/run.mjs`; see the
forecast-scoring skill. Loosening any of it needs Rob's OK.
