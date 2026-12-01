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
