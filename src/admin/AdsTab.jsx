/* Ads — every ReelIntel boost and ad, from both ad accounts.

   Rob boosts from his phone; before 2026-12-03 every boost was paid from
   his personal ad account (937259155739839), which Robbie's key cannot
   see, so Robbie's dashboard showed none of them. The ads-sync function
   now reads both accounts every three hours into public.ad_campaigns,
   and this page shows it - in the admin site, so it can be read anywhere,
   not only on the Mac. Read-only: nothing here changes an ad. */
import React, { useEffect, useMemo, useState } from 'react';
import { T } from '../theme.js';
import { Card, SectionLabel } from '../components.jsx';
import { client } from '../supabase-client.js';

const money = (n) => (n == null ? '—' : `$${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const num = (n) => (n == null ? '—' : Number(n).toLocaleString());
const per = (spend, n) => (n > 0 ? money(spend / n) : '—');
const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const STATUS = {
  ACTIVE: { label: 'Running', color: T.open },
  PAUSED: { label: 'Paused', color: T.inkMute },
  CAMPAIGN_PAUSED: { label: 'Paused', color: T.inkMute },
  IN_PROCESS: { label: 'In review', color: T.warn },
  WITH_ISSUES: { label: 'Has issues', color: T.closed },
  ARCHIVED: { label: 'Ended', color: T.inkMute },
  ENDED: { label: 'Ended', color: T.inkMute },
  NOT_DELIVERING: { label: 'Not delivering', color: T.warn },
};
const cleanName = (n) => String(n || '').replace(/^Post:\s*"?/, '').replace(/"$/, '');

function Stat({ label, value, sub }) {
  return (
    <Card style={{ padding: 14 }}>
      <div style={{ fontSize: 12, letterSpacing: 1, textTransform: 'uppercase', color: T.inkMute, fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 800, color: T.ink, marginTop: 4 }}>{value}</div>
      {sub && <div style={{ fontSize: 13, color: T.inkMute, marginTop: 2 }}>{sub}</div>}
    </Card>
  );
}

export default function AdsTab() {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    (async () => {
      const c = client();
      if (!c) { setErr('No Supabase client.'); return; }
      const { data, error } = await c.from('ad_campaigns').select('*').order('start_time', { ascending: false });
      if (error) setErr(error.message); else setRows(data || []);
    })();
  }, []);

  const t = useMemo(() => {
    const r = rows || [];
    const s = (k) => r.reduce((a, x) => a + Number(x[k] || 0), 0);
    return { spend: s('spend'), reach: s('reach'), clicks: s('link_clicks'), visits: s('landing_views'),
      eng: s('engagements'), spend7: s('spend_7d'), running: r.filter((x) => x.status === 'ACTIVE').length,
      synced: r.reduce((a, x) => (x.synced_at > a ? x.synced_at : a), '') };
  }, [rows]);

  if (err) return <Card style={{ color: T.closed }}>{err}</Card>;
  if (!rows) return <div style={{ color: T.inkMute }}>Loading…</div>;

  return (
    <div style={{ display: 'grid', gap: 14, maxWidth: 1000 }}>
      <div>
        <SectionLabel>Ads</SectionLabel>
        <div style={{ color: T.inkMute, fontSize: 15, marginTop: 4 }}>
          Every ReelIntel boost and ad, from both ad accounts. Updated every three hours
          {t.synced ? ` · last ${new Date(t.synced).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}.
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
        <Stat label="Spent, all time" value={money(t.spend)} sub={`${money(t.spend7)} in the last 7 days`} />
        <Stat label="People reached" value={num(t.reach)} sub="added across boosts" />
        <Stat label="Site visits" value={num(t.visits)} sub={`${per(t.spend, t.visits)} each`} />
        <Stat label="Engagements" value={num(t.eng)} sub={`${per(t.spend, t.eng)} each`} />
        <Stat label="Running now" value={num(t.running)} sub={`of ${rows.length} boosts`} />
      </div>

      {rows.map((r) => {
        const st = STATUS[r.status] || { label: r.status, color: T.inkMute };
        const visitsGoal = r.landing_views > 0 || r.link_clicks > 0;
        return (
          <Card key={r.id} style={{ padding: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <div style={{ fontWeight: 700, color: T.ink, fontSize: 16, minWidth: 0, flex: '1 1 300px', overflowWrap: 'anywhere' }}>{cleanName(r.name)}</div>
              <div style={{ color: st.color, fontWeight: 800, fontSize: 13 }}>{st.label}</div>
            </div>
            <div style={{ color: T.inkMute, fontSize: 13, marginTop: 2 }}>
              Started {day(r.start_time)}{r.stop_time ? ` · ends ${day(r.stop_time)}` : ''}
              {r.daily_budget ? ` · ${money(r.daily_budget)}/day` : r.lifetime_budget ? ` · ${money(r.lifetime_budget)} total budget` : ''}
              {` · ad account ${r.ad_account}`}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10, marginTop: 12 }}>
              {[
                ['Spent', money(r.spend)],
                ['Reached', num(r.reach)],
                visitsGoal ? ['Site visits', num(r.landing_views)] : ['Engagements', num(r.engagements)],
                visitsGoal ? ['Cost per visit', per(r.spend, r.landing_views)] : ['Cost per engagement', per(r.spend, r.engagements)],
                ['Last 7 days', money(r.spend_7d)],
              ].map(([k, v]) => (
                <div key={k} style={{ background: T.oceanDeep, borderRadius: 8, padding: '8px 10px' }}>
                  <div style={{ fontSize: 12, color: T.inkMute }}>{k}</div>
                  <div style={{ fontSize: 17, fontWeight: 800, color: T.ink }}>{v}</div>
                </div>
              ))}
            </div>
          </Card>
        );
      })}
      {!rows.length && <Card style={{ color: T.inkMute }}>No ReelIntel ads found yet.</Card>}
    </div>
  );
}
