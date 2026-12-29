/* Weekly Waters Report — review and approve.

   The cron builds a draft every Sunday at 6 PM CT and stops. Nothing reaches a
   subscriber until someone here has read the rendered email and pressed
   send. The payload of this email is fishing regulations: a wrong season
   mailed to every angler in a state is the one mistake that cannot be
   taken back, and no freshness check is a substitute for a person
   looking at it.

   An edition arrives in one of two states. `draft` is ready to read.
   `blocked` means the generator found a regulation it could not vouch
   for — those rows are listed, and the send button is not offered. */
import React, { useCallback, useEffect, useState } from 'react';
import { T } from '../theme.js';
import { Card, GhostButton, SectionLabel } from '../components.jsx';
import { client, SUPABASE_URL, SUPABASE_ANON_KEY } from '../supabase-client.js';

const WATERS = [
  { id: 'al_state',    label: 'Alabama' },
  { id: 'ms_state',    label: 'Mississippi' },
  { id: 'la_state',    label: 'Louisiana' },
  { id: 'tx_state',    label: 'Texas' },
  { id: 'fl_state',    label: 'Florida Gulf' },
  { id: 'fl_atlantic', label: 'Florida Atlantic' },
];

// The one person who approves an edition before it goes out.
const APPROVER = 'robert@reelintel.ai';

const STATUS = {
  draft:     { label: 'Ready to review', color: T.brass },
  blocked:   { label: 'Blocked',         color: T.closed },
  approved:  { label: 'Approved',        color: T.warn },
  sent:      { label: 'Sent',            color: T.open },
  discarded: { label: 'Discarded',       color: T.inkMute },
};

/* The Thursday this week's editions belong to. Must match weekStart()
   in weekly-report-generate — if the two disagree, the board looks at a
   different week than the one the cron is filling and every edition
   reads as 'not generated'. */
function thisWeekStart(now = new Date()) {
  const d = new Date(now);
  const back = (d.getUTCDay() - 4 + 7) % 7;   // 4 = Thursday
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

const fmt = (t) => t ? new Date(t).toLocaleString(undefined,
  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';

const ARCHIVED = new Set(['sent', 'discarded']);

export default function WeeklyEmailTab() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [openId, setOpenId] = useState(null);
  const week = thisWeekStart();
  // The function's own reply. Kept and shown because three rounds of
  // 'it looks the same' were three rounds of guessing at what a
  // successful-looking call actually returned.
  const [lastReply, setLastReply] = useState(null);
  // How many anglers each water would actually reach. Without this the
  // operator cannot tell which editions are worth generating, and five
  // of the six buttons do nothing for reasons the screen never states.
  const [counts, setCounts] = useState(null);

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    const c = client();
    if (!c) { setErr('No Supabase client.'); setLoading(false); return; }
    const { data, error } = await c.from('weekly_emails')
      .select('*').order('week_start', { ascending: false }).limit(40);
    if (error) setErr(error.message); else setRows(data || []);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let alive = true;
    (async () => {
      const c = client();
      if (!c) return;
      const out = {};
      for (const w of WATERS) {
        const { data } = await c.rpc('weekly_email_audience', { p_jurisdiction: w.id });
        out[w.id] = Array.isArray(data) ? data.length : 0;
      }
      if (alive) setCounts(out);
    })();
    return () => { alive = false; };
  }, [rows]);

  /* Raw fetch rather than functions.invoke. invoke collapses every
     failure into "Failed to send a request to the Edge Function" — a
     boot crash, a 500, a CORS preflight rejection and a network drop all
     read identically, which is three rounds of guessing. This reports
     the status line and the body. */
  const generate = async (jurisdiction, exclude) => {
    setBusy('generate'); setErr('');
    const url = `${SUPABASE_URL}/functions/v1/weekly-report-generate`;
    try {
      const c = client();
      const { data: sess } = await c.auth.getSession();
      const token = sess?.session?.access_token || SUPABASE_ANON_KEY;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jurisdiction, force: true, exclude: exclude || [] }),
      });
      const raw = await res.text();
      let parsed = null;
      try { parsed = JSON.parse(raw); } catch { /* not JSON — show it raw */ }
      setLastReply({
        at: new Date().toISOString(), jurisdiction,
        status: `${res.status} ${res.statusText}`,
        data: parsed ?? raw.slice(0, 1200),
        error: res.ok ? null : `HTTP ${res.status}`,
      });
      if (!res.ok) setErr(parsed?.detail
        ? `Generate failed — ${parsed.error}. Detail in the box above.`
        : `Generate failed — HTTP ${res.status}. See the box above.`);
      else if (parsed?.skipped) setErr(`Nothing generated: ${parsed.skipped}`);
      await load();
    } catch (e) {
      // A throw here is the network layer, not the function: DNS, CORS
      // preflight, or the function not answering at all.
      setLastReply({
        at: new Date().toISOString(), jurisdiction, status: 'no response',
        data: { url, message: String(e?.message || e) },
        error: 'the request never reached the function',
      });
      setErr('The request never reached the function — see the box above.');
    } finally { setBusy(''); }
  };

  const act = async (id, opts) => {
    setBusy(id); setErr('');
    try {
      const c = client();
      const { data, error } = await c.functions.invoke('weekly-report-send', {
        body: { id, ...opts },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      await load();
      return data;
    } catch (e) {
      setErr(e?.message || 'Send failed.');
    } finally { setBusy(''); }
  };

  const discard = async (id) => {
    setBusy(id);
    const c = client();
    await c.from('weekly_emails').update({ status: 'discarded' }).eq('id', id);
    await load(); setBusy('');
  };

  const renderRow = (r) => {
        const st = STATUS[r.status] || STATUS.draft;
        const open = openId === r.id;
        const changes = Array.isArray(r.payload?.changes) ? r.payload.changes : [];
        const blockers = Array.isArray(r.block_reasons) ? r.block_reasons : [];
        return (
          <Card key={r.id} style={{ marginBottom: 10, padding: 0, overflow: 'hidden',
                                    borderColor: r.status === 'blocked' ? `${T.closed}55` : T.cardEdge }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '12px 14px', flexWrap: 'wrap' }}>
              <span style={{
                fontSize: 10.5, fontWeight: 800, letterSpacing: 0.6, textTransform: 'uppercase',
                color: st.color, border: `1px solid ${st.color}55`, padding: '3px 8px', borderRadius: 999,
              }}>{st.label}</span>
              <div style={{ flex: 1, minWidth: 220 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: T.ink }}>{r.subject}</div>
                <div style={{ fontSize: 11.5, color: T.inkMute, marginTop: 3 }}>
                  week of {r.week_start} · {r.recipient_count} recipient{r.recipient_count === 1 ? '' : 's'} ·
                  {' '}{changes.length} change{changes.length === 1 ? '' : 's'} · generated {fmt(r.generated_at)}
                  {r.sent_at ? ` · sent ${fmt(r.sent_at)}` : ''}
                  {/* The updater's backlog. Shown because it is worth knowing, and
                      greyed because it never stops a send — only the regulations
                      this edition prints can do that. */}
                  {r.payload?.stale_coverage > 0 && (
                    <span style={{ color: T.inkMute }}>
                      {' '}· {r.payload.stale_coverage} of {r.payload.total_rows} rows past re-check
                    </span>
                  )}
                </div>
                {/* WHY it is blocked, without opening it.
                    "Blocked" on its own sends you into each draft to find out
                    which record is holding it up, and with several waters
                    blocked that is several round trips to learn something the
                    row already knows. */}
                {blockers.length > 0 && (
                  <div style={{ fontSize: 11.5, color: T.closed, marginTop: 4, lineHeight: 1.5 }}>
                    Held by {blockers.slice(0, 3).map(b =>
                      `${b.species_id}${b.days != null ? ` (${b.days}d)` : ` (${b.reason})`}`).join(', ')}
                    {blockers.length > 3 ? ` and ${blockers.length - 3} more` : ''}
                  </div>
                )}
              </div>
              {/* One press to send the edition without the records that are
                  holding it. The alternative on a Sunday evening is clearing
                  them one at a time, and the reader is told what was left out
                  either way. */}
              {blockers.length > 0 && (
                <GhostButton
                  disabled={busy === 'generate'}
                  style={{ color: T.warn, borderColor: T.warn }}
                  onClick={() => {
                    if (!window.confirm(
                      `Leave out ${blockers.length} unverified regulation`
                      + `${blockers.length === 1 ? '' : 's'} and regenerate?\n\n`
                      + blockers.map(b => `· ${b.species_id} (${b.days != null ? b.days + ' days old' : b.reason})`).join('\n')
                      + '\n\nThe email will say what was left out.')) return;
                    generate(r.jurisdiction_id,
                      blockers.map(b => `${b.species_id}|${b.jurisdiction_id}`));
                  }}
                >Leave all out &amp; regenerate</GhostButton>
              )}
              <GhostButton onClick={() => setOpenId(open ? null : r.id)}>
                {open ? 'Hide' : 'Review'}
              </GhostButton>
            </div>

            {open && (
              <div style={{ borderTop: `1px solid ${T.cardEdge}`, padding: 14 }}>

                {blockers.length > 0 && (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: T.closed, marginBottom: 6 }}>
                      This edition cannot send — {blockers.length} regulation{blockers.length === 1 ? '' : 's'} could not be verified
                    </div>
                    <div style={{ fontSize: 12.5, color: T.inkSoft, lineHeight: 1.6 }}>
                      {blockers.slice(0, 12).map((b, i) => (
                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10,
                                              flexWrap: 'wrap', padding: '3px 0' }}>
                          <span style={{ flex: 1, minWidth: 200 }}>
                            {b.species_id} in {b.jurisdiction_id} — {b.reason}
                            {b.days != null ? ` (${b.days} days old)` : ''}
                          </span>
                          {/* Leaving one row out beats both alternatives: printing
                              a season nobody confirmed, or an edition that can
                              never send because one record is stuck. The reader is
                              told what was left out. */}
                          <GhostButton
                            disabled={busy === 'generate'}
                            onClick={() => generate(r.jurisdiction_id,
                              [`${b.species_id}|${b.jurisdiction_id}`])}
                          >Leave out &amp; regenerate</GhostButton>
                        </div>
                      ))}
                      {blockers.length > 12 && <div>…and {blockers.length - 12} more</div>}
                    </div>
                    <div style={{ fontSize: 11.5, color: T.inkMute, marginTop: 8, lineHeight: 1.5 }}>
                      These are regulations this edition would have printed. Fix them in Regulations,
                      then generate the draft again.
                      {r.payload?.refresh_started > 0 && (
                        <>
                          {' '}A re-check of {r.payload.refresh_started}{' '}
                          {r.payload.refresh_started === 1 ? 'regulation is' : 'regulations are'} running in
                          the background now. Give it a minute and hit Regenerate — it usually clears
                          without any work from you.
                        </>
                      )}
                    </div>
                  </div>
                )}

                {/* The rendered email itself. An iframe with no allow-same-origin
                    so the preview cannot touch the admin console around it —
                    this html is built by a function, but it is still a document
                    being rendered inside a privileged page. */}
                <div style={{ fontSize: 11.5, fontWeight: 800, letterSpacing: 1.2, color: T.inkMute, marginBottom: 8 }}>
                  PREVIEW
                </div>
                <iframe
                  title={`Preview ${r.week_start}`}
                  sandbox=""
                  srcDoc={r.html}
                  style={{ width: '100%', height: 620, border: `1px solid ${T.cardEdge}`,
                           borderRadius: 10, background: '#06111F' }}
                />

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                  {/* One destination, whoever is signed in. There is a
                      single approver, so a button that mails the draft to
                      "me" invites the preparer to review their own work. */}
                  <GhostButton
                    disabled={busy === r.id}
                    onClick={() => act(r.id, { test: true, to: APPROVER })}
                  >Send draft to {APPROVER} for approval</GhostButton>
                  {r.status === 'draft' && (
                    <button
                      disabled={busy === r.id}
                      onClick={() => {
                        const n = r.recipient_count;
                        if (window.confirm(`Send this to ${n} angler${n === 1 ? '' : 's'} in ${r.jurisdiction_id}? This cannot be undone.`)) {
                          act(r.id, {});
                        }
                      }}
                      style={{
                        background: T.brass, color: T.oceanDeep, border: 'none', borderRadius: 10,
                        padding: '10px 18px', fontSize: 14, fontWeight: 800, cursor: 'pointer',
                      }}>
                      Approve &amp; send to {r.recipient_count}
                    </button>
                  )}
                  {r.status !== 'sent' && r.status !== 'discarded' && (
                    <GhostButton disabled={busy === r.id} onClick={() => discard(r.id)}>Discard</GhostButton>
                  )}
                </div>

                {Array.isArray(r.payload?.excluded) && r.payload.excluded.length > 0 && (
                  <div style={{ fontSize: 12.5, color: T.warn, marginTop: 10, lineHeight: 1.55 }}>
                    Left out of this edition, and named as such in the email:{' '}
                    {r.payload.excluded.map(x => `${x.species} (${x.jurisdiction_label})`).join(', ')}
                  </div>
                )}

                {r.send_error && (
                  <div style={{ fontSize: 12.5, color: T.warn, marginTop: 10, lineHeight: 1.5 }}>
                    {r.send_error}
                  </div>
                )}
              </div>
            )}
          </Card>
        );
  };

  return (
    <div>
      <SectionLabel>Weekly Waters Report</SectionLabel>
      <div style={{ fontSize: 13, color: T.inkSoft, lineHeight: 1.55, marginBottom: 14, maxWidth: '62ch' }}>
        Drafts are built every Sunday at 6 PM Central, one per waters with subscribers, and refreshed
        Monday at 5:45 AM until approved. Only editions you approve here send, Monday at 6 AM. Send a test to yourself first — it is the only way to see how a
        real mail client renders it.
      </div>

      <Card style={{ marginBottom: 16, padding: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
                      gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: 1.2, color: T.inkMute }}>
            THIS WEEK — {week}
          </div>
          <div style={{ fontSize: 11.5, color: T.inkMute }}>
            Built Sunday 6 PM · sends Monday 6 AM · only what you approve.
          </div>
        </div>

        <div style={{ display: 'grid', gap: 6 }}>
          {WATERS.map(w => {
            // The records holding this water's draft, if it is blocked.
            const blockedOf = (rr) => (rr?.status === 'blocked' && Array.isArray(rr.block_reasons))
              ? rr.block_reasons : [];
            const n = counts ? counts[w.id] : null;
            const row = rows.find(r => r.jurisdiction_id === w.id && r.week_start === week);
            const st = row ? (STATUS[row.status] || STATUS.draft) : null;
            const sent = row?.status === 'sent';
            const none = n === 0;

            // What this water is waiting on, in one phrase.
            const state = none            ? { label: 'No subscribers', color: T.inkMute }
                        : sent            ? { label: `Sent to ${row.recipient_count}`, color: T.open }
                        : row?.status === 'blocked'  ? { label: 'Blocked', color: T.closed }
                        : row?.status === 'approved' ? { label: 'Approved, sending', color: T.warn }
                        : row?.status === 'discarded'? { label: 'Discarded', color: T.inkMute }
                        : row             ? { label: 'Ready to review', color: T.brass }
                                          : { label: 'Not generated', color: T.warn };

            return (
              <div key={w.id} style={{
                display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
                padding: '10px 12px', borderRadius: 10,
                background: sent ? 'rgba(50,209,123,0.07)' : T.oceanDeep,
                border: `1px solid ${sent ? `${T.open}44` : T.cardEdge}`,
                opacity: none ? 0.55 : 1,
              }}>
                {/* A sent edition carries a tick, so 'done' reads without
                    having to parse a word. */}
                <span style={{ width: 18, flexShrink: 0, color: sent ? T.open : T.inkMute, fontSize: 15 }}>
                  {sent ? '✓' : '·'}
                </span>
                <div style={{ flex: 1, minWidth: 130, fontSize: 14, fontWeight: 700, color: T.ink }}>
                  {w.label}
                </div>
                <div style={{ fontSize: 12.5, color: T.inkMute, minWidth: 96 }}>
                  {n == null ? '…' : n === 1 ? '1 subscriber' : `${n} subscribers`}
                </div>
                <div style={{ fontSize: 12, fontWeight: 800, color: state.color, minWidth: 128 }}>
                  {state.label}
                </div>
                {/* Regenerating a BLOCKED edition with no exclusions cannot
                    clear it — the same unverified record blocks it again, and
                    the reply reads "blocked: 1, excluded: 0" for the second
                    time. There were two Regenerate affordances and only the
                    one further down the page could ever unblock anything.
                    This button now does the thing the state calls for, and
                    says which. */}
                {/* Two ways out of a block, because there are two reasons
                    to be in one. Leaving the record out is right when it
                    cannot be confirmed; but once it HAS been verified in
                    the Regulations tab, the stored blocker list is simply
                    out of date, and the only button on offer would have
                    dropped a species that is now fine. */}
                {!none && !sent && blockedOf(row).length > 0 && (
                  <GhostButton
                    disabled={busy === 'generate'}
                    onClick={() => generate(w.id)}
                  >
                    Re-check & regenerate
                  </GhostButton>
                )}
                {!none && !sent && (
                  <GhostButton
                    disabled={busy === 'generate'}
                    style={blockedOf(row).length ? { color: T.warn, borderColor: T.warn } : undefined}
                    onClick={() => {
                      const bl = blockedOf(row);
                      if (!bl.length) { generate(w.id); return; }
                      if (!window.confirm(
                        `${w.label} is held by ${bl.length} unverified regulation`
                        + `${bl.length === 1 ? '' : 's'}. Leave ${bl.length === 1 ? 'it' : 'them'} out and regenerate?\n\n`
                        + bl.map(b => `· ${b.species_id} (${b.days != null ? b.days + ' days old' : b.reason})`).join('\n')
                        + '\n\nThe email will say what was left out.')) return;
                      generate(w.id, bl.map(b => `${b.species_id}|${b.jurisdiction_id}`));
                    }}
                  >
                    {blockedOf(row).length ? 'Leave out & regenerate' : row ? 'Regenerate' : 'Generate'}
                  </GhostButton>
                )}
                {sent && (
                  <div style={{ fontSize: 11.5, color: T.inkMute }}>{fmt(row.sent_at)}</div>
                )}
              </div>
            );
          })}
        </div>

        {lastReply && (
          <div style={{ marginTop: 12, padding: 10, background: T.oceanDeep,
                        border: `1px solid ${T.cardEdge}`, borderRadius: 8 }}>
            <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: 1.2,
                          color: T.inkMute, marginBottom: 6 }}>
              LAST GENERATE — {lastReply.jurisdiction}
              {lastReply.status ? ` · ${lastReply.status}` : ''}
            </div>
            <pre style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, color: T.inkSoft,
                          whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
{JSON.stringify(
  lastReply.error ? { error: lastReply.error, detail: lastReply.data } : lastReply.data,
  null, 2)}
            </pre>
          </div>
        )}
      </Card>

      {err && (
        <Card style={{ marginBottom: 12, padding: 12, borderColor: `${T.closed}66` }}>
          <div style={{ fontSize: 13, color: T.closed }}>{err}</div>
        </Card>
      )}

      {loading && <div style={{ color: T.inkMute, fontSize: 13 }}>Loading…</div>}
      {!loading && rows.length === 0 && (
        <div style={{ color: T.inkMute, fontSize: 13 }}>No editions yet.</div>
      )}

      {/* Current editions first; anything already sent or discarded goes
          into a closed Archive below (Rob, 2026-12-29), so the editions
          that still need a decision are the only ones in view. */}
      {rows.filter(r => !ARCHIVED.has(r.status)).map(renderRow)}
      {rows.some(r => ARCHIVED.has(r.status)) && (
        <details style={{ marginTop: 18 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 800, letterSpacing: 1.2,
                            color: T.inkMute, padding: '8px 0' }}>
            ARCHIVE &middot; {rows.filter(r => ARCHIVED.has(r.status)).length} sent or discarded
          </summary>
          <div style={{ marginTop: 8 }}>
            {rows.filter(r => ARCHIVED.has(r.status)).map(renderRow)}
          </div>
        </details>
      )}
    </div>
  );
}
