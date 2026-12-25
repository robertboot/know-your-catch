/* Content calendar — every post ReelIntel plans to put in public.

   Rob asked for one place to add, edit and approve marketing content
   (2026-12-01). The rule this screen enforces is the one he set: a post
   goes out only after he has approved those exact words. Claude drafts
   most of them from the verified regulation data. An approved post is
   published by the server (publish-posts, 8:03 AM Central on its date)
   to the ReelIntel or Harper Wells Page and marked posted here.

   The database holds the line, not this screen: only Robert's sign-in
   can approve, an approved post that someone else edits becomes a draft
   again, and only an approved post can be marked posted
   (marketing_posts_guard, supabase/marketing-posts.sql). */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { T } from '../theme.js';
import { Card, GhostButton, SectionLabel } from '../components.jsx';
import { client } from '../supabase-client.js';

const KINDS = { season: 'Season change', keep: 'Can I keep it?', catch: 'Featured catch', app: 'App feature', other: 'Other' };
const PAGES = { reelintel: 'ReelIntel Page', harper: 'Harper Wells Page' };
/* Which Page a post goes to, shown as the chip's fill. The left stripe is
   the status. Harper's colour is one no status uses: on 2026-12-04 her
   posts read as "yellow" only because they were all awaiting approval,
   and Rob could not tell the two Pages apart. */
const PAGE_LOOK = {
  reelintel: { color: T.brass, fill: 'rgba(25,212,242,0.14)', tag: 'ReelIntel' },
  harper:    { color: '#E879F9', fill: 'rgba(232,121,249,0.22)', tag: 'Harper' },
};
const pageLook = (r) => PAGE_LOOK[r.page] || PAGE_LOOK.reelintel;
const when = (ts) => ts ? new Date(ts).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Chicago' }) + ' Central' : '';
const CHANNELS = { facebook_instagram: 'Facebook + Instagram', facebook: 'Facebook', instagram: 'Instagram', email: 'Email', other: 'Other' };
const STATUS = {
  draft:    { label: 'Needs your approval', color: T.warn },
  approved: { label: 'Approved — waiting to post', color: T.brass },
  posted:   { label: 'Posted', color: T.open },
  skipped:  { label: 'Skipped', color: T.inkMute },
};
const APPROVERS = ['robertb1023@me.com', 'robert@reelintel.ai'];

const iso = (d) => d.toISOString().slice(0, 10);
const dayLabel = (s) => new Date(s + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
const blank = (date) => ({ post_date: date || iso(new Date()), page: 'reelintel', channel: 'facebook_instagram', kind: 'other', title: '', body: '', link: '', image_url: '', image_urls: [], video_url: '', image_note: '', notes: '' });

// The fields the edit form can change.
const EDITABLE = ['post_date', 'page', 'channel', 'kind', 'title', 'body', 'link', 'image_urls', 'video_url', 'image_note', 'notes'];
const norm = (v) => (Array.isArray(v) ? (v.length ? JSON.stringify(v) : '') : v == null ? '' : String(v).trim() === '' ? '' : v);
/* Every photo on a post (Rob, 2026-12-08: several per post). Older rows
   carry only image_url. */
const photosOf = (r) => (Array.isArray(r?.image_urls) && r.image_urls.length ? r.image_urls : (r?.image_url ? [r.image_url] : []));

/* A post for the whole Gulf must not send readers to one state's page.
   Twice on 2026-12-01 a post naming four states linked to Alabama's
   page; Rob caught both. A link to /regulations/<one water>/... in a
   post that names two or more states is flagged here and cannot be
   approved until the link is the all-waters page (/regulations/fish/...)
   or the regulations home. */
const STATES = ['Alabama', 'Mississippi', 'Louisiana', 'Texas', 'Florida'];
const ONE_WATER = /reelintel\.ai\/regulations\/(alabama|mississippi|louisiana|texas|florida-gulf|florida-atlantic|federal-gulf|federal-south-atlantic)\//i;
export function oneStateLinkProblem(post) {
  const text = `${post.body || ''}\n${post.link || ''}`;
  const m = text.match(ONE_WATER);
  if (!m) return null;
  const named = STATES.filter((st) => new RegExp(`\\b${st}\\b`).test(post.body || ''));
  if (named.length < 2) return null;
  return `This post names ${named.length} states (${named.join(', ')}) but links to one water's page (${m[1]}). Link to the all-waters page for the fish, like reelintel.ai/regulations/fish/sheepshead/, or to reelintel.ai/regulations/.`;
}

const field = {
  width: '100%', boxSizing: 'border-box', background: T.oceanDeep, color: T.ink,
  border: `1px solid ${T.cardEdge}`, borderRadius: 8, padding: '10px 12px', fontSize: 16, fontFamily: 'inherit',
};
const small = { fontSize: 13, color: T.inkMute, marginBottom: 4, display: 'block' };

export default function ContentCalendarTab() {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [me, setMe] = useState('');
  const [edit, setEdit] = useState(null);      // the row being edited, or a blank one
  /* The edit form sits above the calendar, and the post being edited is
     below it, so tapping Edit looked like nothing happened (Rob,
     2026-12-05). Bring the form into view whenever it opens. */
  const editRef = useRef(null);
  const editKey = edit ? (edit.id || `new:${edit.post_date}`) : null;
  useEffect(() => {
    if (editKey) setTimeout(() => editRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 30);
  }, [editKey]);
  const [busy, setBusy] = useState(false);
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [openId, setOpenId] = useState(null);   // the post whose card is showing
  const [uploading, setUploading] = useState(false);
  /* Newsletter cards (Rob, 2026-12-08): every Monday shows a yellow card
     for that week's email - its editions' status and the featured PB
     photo, which can be added here. */
  const [emails, setEmails] = useState([]);
  const [spots, setSpots] = useState([]);
  const [newsDay, setNewsDay] = useState(null);   // the Monday whose newsletter card is open

  /* The graphic goes to the public `marketing` bucket and its address is
     kept on the post. A new name every time, so replacing a picture
     never shows an older one from a cache. */
  const pickImage = async (file) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setErr('That picture is over 10 MB. Use a smaller one.'); return; }
    setUploading(true); setErr('');
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const name = `${iso(new Date())}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
    const c = client();
    const { error } = await c.storage.from('marketing').upload(name, file, { contentType: file.type || undefined, upsert: false });
    setUploading(false);
    if (error) { setErr(`Picture did not upload: ${error.message}`); return; }
    const { data } = c.storage.from('marketing').getPublicUrl(name);
    setEdit((e) => ({ ...e, image_urls: [...photosOf(e), data.publicUrl].slice(0, 10) }));
  };

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    const c = client();
    if (!c) { setErr('No Supabase client.'); setLoading(false); return; }
    const { data: sess } = await c.auth.getSession();
    setMe((sess?.session?.user?.email || '').toLowerCase());
    const { data, error } = await c.from('marketing_posts').select('*').order('post_date', { ascending: true }).limit(400);
    if (error) setErr(error.message); else setRows(data || []);
    const since = new Date(Date.now() - 120 * 86400_000).toISOString().slice(0, 10);
    const [{ data: em }, { data: sp }] = await Promise.all([
      c.from('weekly_emails').select('jurisdiction_id, week_start, status, sent_at, recipient_count').gte('week_start', since),
      c.from('newsletter_spotlight').select('*').order('created_at', { ascending: false }).limit(60),
    ]);
    setEmails(em || []); setSpots(sp || []);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  const canApprove = APPROVERS.includes(me);
  const today = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const local = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  /* The month as whole weeks, Sunday first: the days before the 1st and
     after the last are drawn too, dimmed, so every row has seven boxes. */
  const weeks = useMemo(() => {
    const start = new Date(month); start.setDate(1 - start.getDay());
    const out = [];
    for (let w = 0; w < 6; w++) {
      const row = [];
      for (let d = 0; d < 7; d++) { const x = new Date(start); x.setDate(start.getDate() + w * 7 + d); row.push(x); }
      if (w >= 4 && row[0].getMonth() !== month.getMonth()) break;
      out.push(row);
    }
    return out;
  }, [month]);
  const byDay = useMemo(() => {
    const m = new Map();
    for (const r of rows) { if (!m.has(r.post_date)) m.set(r.post_date, []); m.get(r.post_date).push(r); }
    return m;
  }, [rows]);
  const open = rows.find((r) => r.id === openId) || null;
  const shiftMonth = (n) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));
  const waiting = rows.filter((r) => r.status === 'draft').length;
  // The newsletter is labelled by the Thursday before the Monday it sends.
  const weekKey = (mondayIso) => { const d = new Date(mondayIso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 4); return d.toISOString().slice(0, 10); };
  const newsFor = (mondayIso) => {
    const wk = weekKey(mondayIso);
    const eds = emails.filter((e) => e.week_start === wk);
    const spot = spots.find((x) => x.used_week === wk)
      || (mondayIso >= today ? spots.find((x) => !x.used_week) : null) || null;
    const sent = eds.filter((e) => e.status === 'sent').length;
    const approved = eds.filter((e) => e.status === 'approved').length;
    const status = !eds.length ? (mondayIso < today ? 'none' : 'upcoming') : sent === eds.length ? 'sent' : (sent || approved) ? 'partly' : 'draft';
    return { wk, eds, spot, sent, approved, status };
  };
  const NEWS_COLOR = { sent: T.open, partly: T.brass, draft: T.warn, upcoming: T.warn, none: T.inkMute };

  /* Save ONLY what was changed in this form, and never over a newer change.
     On 2026-12-01 Rob opened a post to attach a graphic; while the form
     was open the wording and link were corrected; pressing Save wrote the
     whole old form back and undid the correction. A form is a copy of
     the post as it was when opened. So: only the fields Rob actually
     touched are sent, and if one of THOSE fields was changed by someone
     else in the meantime, nothing is saved and he is told which. */
  const pickVideo = async (file) => {
    if (file.size > 200 * 1024 * 1024) { setErr('That video is over 200 MB.'); return; }
    setUploading(true); setErr('');
    const ext = (file.name.split('.').pop() || 'mp4').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp4';
    const name = `video/${iso(new Date())}-${Math.random().toString(36).slice(2, 10)}.${ext}`;
    const c = client();
    const { error } = await c.storage.from('marketing').upload(name, file, { contentType: file.type || 'video/mp4', upsert: false });
    setUploading(false);
    if (error) { setErr(`Video did not upload: ${error.message}`); return; }
    setEdit((e) => ({ ...e, video_url: c.storage.from('marketing').getPublicUrl(name).data.publicUrl }));
  };

  const save = async () => {
    if (!edit.body.trim()) { setErr('The post needs some words.'); return; }
    setBusy(true); setErr('');
    const c = client();
    const now = {
      post_date: edit.post_date, page: edit.page || 'reelintel', channel: edit.channel, kind: edit.kind, title: (edit.title || '').trim(),
      body: edit.body, link: edit.link?.trim() || null,
      image_urls: photosOf(edit), image_url: photosOf(edit)[0] || null, video_url: edit.video_url || null,
      image_note: edit.image_note?.trim() || null, notes: edit.notes?.trim() || null,
    };
    if (!edit.id) {
      const { error } = await c.from('marketing_posts').insert(now);
      setBusy(false);
      if (error) { setErr(error.message); return; }
      setEdit(null); load(); return;
    }
    const was = edit._orig || {};
    const changed = EDITABLE.filter((k) => norm(now[k]) !== norm(was[k]));
    if (!changed.length) { setBusy(false); setOpenId(edit.id); setEdit(null); return; }
    const { data: live, error: readErr } = await c.from('marketing_posts').select('*').eq('id', edit.id).maybeSingle();
    if (readErr || !live) { setBusy(false); setErr(readErr?.message || 'This post no longer exists.'); return; }
    const clash = changed.filter((k) => norm(live[k]) !== norm(was[k]));
    if (clash.length) {
      const names = { body: 'the words', link: 'the link', image_url: 'the graphic', image_urls: 'the photos', video_url: 'the video', post_date: 'the date', title: 'the short name', channel: 'where it goes', kind: 'the kind', image_note: 'the graphic note', notes: 'the notes' };
      setBusy(false);
      setErr(`Not saved. While you had this open, someone else changed ${clash.map((k) => names[k] || k).join(' and ')}. Tap Cancel, open the post again to see the latest, then make your change.`);
      return;
    }
    const patch = Object.fromEntries(changed.map((k) => [k, now[k]]));
    if (changed.includes('image_urls')) patch.image_url = now.image_url;
    const { error } = await c.from('marketing_posts').update(patch).eq('id', edit.id);
    setBusy(false);
    if (error) { setErr(error.message); return; }
    setOpenId(edit.id);
    setEdit(null); load();
  };

  const setStatus = async (row, status, extra = {}) => {
    setBusy(true); setErr('');
    const { error } = await client().from('marketing_posts').update({ status, ...extra }).eq('id', row.id);
    setBusy(false);
    if (error) setErr(error.message);
    load();
  };

  const remove = async (row) => {
    if (!window.confirm('Delete this post from the calendar?')) return;
    const { error } = await client().from('marketing_posts').delete().eq('id', row.id);
    if (error) setErr(error.message); else setOpenId(null);
    load();
  };

  return (
    <div style={{ display: 'grid', gap: 14, maxWidth: 980 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <SectionLabel>Content calendar</SectionLabel>
          <div style={{ color: T.inkMute, fontSize: 15, marginTop: 4 }}>
            {waiting ? `${waiting} post${waiting === 1 ? '' : 's'} waiting for your approval.` : 'Nothing is waiting for approval.'}
            {' '}Nothing is posted until it is approved here.
          </div>
        </div>
        <GhostButton onClick={() => { setOpenId(null); setEdit(blank()); }}>+ Add a post</GhostButton>
      </div>

      {err && <Card style={{ borderColor: T.closed, color: T.closed }}>{err}</Card>}


      {loading && <div style={{ color: T.inkMute }}>Loading…</div>}

      {/* The month. A post is a coloured line on its day; tapping it opens
          the post below. Tapping an empty part of a day starts a new post
          for that date. */}
      <Card style={{ padding: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
          <GhostButton onClick={() => shiftMonth(-1)} style={{ padding: '6px 12px' }}>‹</GhostButton>
          <div style={{ fontWeight: 700, fontSize: 18, color: T.ink }}>
            {month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
          </div>
          <GhostButton onClick={() => shiftMonth(1)} style={{ padding: '6px 12px' }}>›</GhostButton>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 4 }}>
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
            <div key={d} style={{ textAlign: 'center', fontSize: 12, letterSpacing: 1, textTransform: 'uppercase', color: T.inkMute, padding: '2px 0' }}>{d}</div>
          ))}
          {weeks.flat().map((d) => {
            const key = local(d);
            const inMonth = d.getMonth() === month.getMonth();
            const posts = byDay.get(key) || [];
            return (
              <div key={key} onClick={() => { setOpenId(null); setNewsDay(null); setErr(''); setEdit(blank(key)); }}
                style={{
                  minHeight: 84, padding: 4, borderRadius: 8, cursor: 'pointer', minWidth: 0,
                  background: T.oceanDeep, opacity: inMonth ? 1 : 0.4,
                  border: `1px solid ${key === today ? T.brass : T.cardEdge}`,
                }}>
                <div style={{ fontSize: 13, fontWeight: key === today ? 800 : 500, color: key === today ? T.brass : T.inkMute, textAlign: 'right' }}>{d.getDate()}</div>
                {d.getDay() === 1 && (() => {
                  const n = newsFor(key);
                  return (
                    <div title="Weekly newsletter" onClick={(e) => { e.stopPropagation(); setEdit(null); setOpenId(null); setErr(''); setNewsDay(newsDay === key ? null : key); }}
                      style={{
                        marginTop: 3, padding: '3px 5px', borderRadius: 5, fontSize: 12, lineHeight: 1.25, fontWeight: 700,
                        color: '#0b1220', background: 'rgba(255,200,87,0.85)', borderLeft: `3px solid ${NEWS_COLOR[n.status]}`,
                        outline: newsDay === key ? `1.5px solid ${T.brass}` : 'none', overflowWrap: 'anywhere',
                      }}>
                      ✉ Newsletter{n.spot ? ' · PB ✓' : ' · needs PB'}
                    </div>
                  );
                })()}
                {posts.map((r) => {
                  const st = STATUS[r.status] || STATUS.draft;
                  return (
                    <div key={r.id} title={`${st.label} — ${r.title || KINDS[r.kind]}`}
                      onClick={(e) => { e.stopPropagation(); setEdit(null); setErr(''); setNewsDay(null); setOpenId(r.id === openId ? null : r.id); }}
                      style={{
                        marginTop: 3, padding: '3px 5px', borderRadius: 5, fontSize: 12, lineHeight: 1.25, fontWeight: 600,
                        color: T.ink, background: pageLook(r).fill, borderLeft: `3px solid ${st.color}`,
                        outline: r.id === openId ? `1.5px solid ${T.brass}` : 'none',
                        overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere',
                      }}>
                      <span style={{ color: pageLook(r).color, fontWeight: 800 }}>{pageLook(r).tag}: </span>{r.title || KINDS[r.kind] || 'Post'}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 10, fontSize: 13, color: T.inkMute }}>
          {Object.entries(STATUS).map(([k, v]) => (
            <span key={k}><span style={{ display: 'inline-block', width: 3, height: 12, background: v.color, marginRight: 6, verticalAlign: 'middle' }} />{v.label}</span>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', marginTop: 6, fontSize: 13, color: T.inkMute }}>
          {Object.entries(PAGE_LOOK).map(([k, v]) => (
            <span key={k}><span style={{ display: 'inline-block', width: 14, height: 12, borderRadius: 3, background: v.fill, border: `1px solid ${v.color}`, marginRight: 6, verticalAlign: 'middle' }} />{PAGES[k]}</span>
          ))}
        </div>
      </Card>

      <div ref={editRef} style={{ scrollMarginTop: 80 }} />
      {edit && (
        <Card>
          <SectionLabel>{edit.id ? 'Edit post' : 'New post'}</SectionLabel>
          <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
              <label><span style={small}>Date it goes out</span>
                <input type="date" style={field} value={edit.post_date} onChange={(e) => setEdit({ ...edit, post_date: e.target.value })} /></label>
              <label><span style={small}>Which Page</span>
                <select style={field} value={edit.page || 'reelintel'} onChange={(e) => setEdit({ ...edit, page: e.target.value })}>
                  {Object.entries(PAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select></label>
              <label><span style={small}>Where</span>
                <select style={field} value={edit.channel} onChange={(e) => setEdit({ ...edit, channel: e.target.value })}>
                  {Object.entries(CHANNELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select></label>
              <label><span style={small}>Kind</span>
                <select style={field} value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}>
                  {Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select></label>
            </div>
            <label><span style={small}>Short name (only you see this)</span>
              <input style={field} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
            <label><span style={small}>The post, exactly as it will appear</span>
              <textarea style={{ ...field, minHeight: 220, lineHeight: 1.5 }} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>
            <label><span style={small}>Link (optional)</span>
              <input style={field} value={edit.link || ''} onChange={(e) => setEdit({ ...edit, link: e.target.value })} /></label>
            <div>
              <span style={small}>Photos (optional, up to 10; the first one leads)</span>
              {photosOf(edit).length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  {photosOf(edit).map((u, i) => (
                    <div key={u + i} style={{ position: 'relative' }}>
                      <img src={u} alt="" style={{ display: 'block', height: 140, maxWidth: 220, objectFit: 'cover', borderRadius: 8, border: `1px solid ${T.cardEdge}` }} />
                      <button type="button" aria-label="Remove photo" onClick={() => setEdit({ ...edit, image_urls: photosOf(edit).filter((_, k) => k !== i) })}
                        style={{ position: 'absolute', top: 4, right: 4, width: 28, height: 28, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,.7)', color: '#fff', cursor: 'pointer', fontWeight: 900 }}>✕</button>
                      {i > 0 && <button type="button" aria-label="Move earlier" onClick={() => { const a2 = photosOf(edit).slice(); [a2[i - 1], a2[i]] = [a2[i], a2[i - 1]]; setEdit({ ...edit, image_urls: a2 }); }}
                        style={{ position: 'absolute', bottom: 4, left: 4, width: 28, height: 28, borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,.7)', color: '#fff', cursor: 'pointer', fontWeight: 900 }}>‹</button>}
                    </div>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ border: `1.5px solid ${T.brass}`, color: T.brass, padding: '10px 14px', borderRadius: 6, fontSize: 16, fontWeight: 600, cursor: 'pointer' }}>
                  {uploading ? 'Uploading…' : (photosOf(edit).length ? 'Add more photos' : 'Choose photos')}
                  <input type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic" style={{ display: 'none' }} disabled={uploading}
                    onChange={async (e) => { const fs = [...(e.target.files || [])]; e.target.value = ''; for (const f of fs) await pickImage(f); }} />
                </label>
              </div>
            </div>
            <div>
              <span style={small}>Video (optional; posts instead of the photos)</span>
              {edit.video_url && <video src={edit.video_url} controls playsInline style={{ display: 'block', maxWidth: 260, maxHeight: 360, borderRadius: 8, marginBottom: 8 }} />}
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ border: `1.5px solid ${T.brass}`, color: T.brass, padding: '10px 14px', borderRadius: 6, fontSize: 16, fontWeight: 600, cursor: 'pointer' }}>
                  {uploading ? 'Uploading…' : (edit.video_url ? 'Replace video' : 'Choose a video')}
                  <input type="file" accept="video/mp4,video/quicktime" style={{ display: 'none' }} disabled={uploading}
                    onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) await pickVideo(f); }} />
                </label>
                {edit.video_url && <GhostButton onClick={() => setEdit({ ...edit, video_url: '' })} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Remove video</GhostButton>}
              </div>
            </div>
            <label><span style={small}>Note about the graphic (optional)</span>
              <input style={field} value={edit.image_note || ''} onChange={(e) => setEdit({ ...edit, image_note: e.target.value })} /></label>
            <label><span style={small}>Notes for Harper or Claude (optional, never posted)</span>
              <input style={field} value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></label>
            {edit.status === 'approved' && !canApprove && (
              <div style={{ color: T.warn, fontSize: 14 }}>This post is approved. If you change its words it goes back to needing approval.</div>
            )}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <GhostButton onClick={save} disabled={busy || uploading}>{busy ? 'Saving…' : 'Save'}</GhostButton>
              <GhostButton onClick={() => { setEdit(null); setErr(''); }} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Cancel</GhostButton>
            </div>
          </div>
        </Card>
      )}

      {newsDay && !edit && (() => {
        const n = newsFor(newsDay);
        const WATER = { al_state: 'Alabama', ms_state: 'Mississippi', la_state: 'Louisiana', tx_state: 'Texas', fl_state: 'Florida Gulf', fl_atlantic: 'Florida Atlantic' };
        return <NewsletterCard day={newsDay} n={n} WATER={WATER} onClose={() => setNewsDay(null)} onSaved={load} />;
      })()}

      {!edit && !open && !loading && !newsDay && (
        <div style={{ color: T.inkMute, fontSize: 15 }}>Tap a post to open it, or tap a day to add one.</div>
      )}

      {open && !edit && [open].map((r) => {
        const st = STATUS[r.status] || STATUS.draft;
        return (
          <Card key={r.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <div style={{ fontWeight: 700, color: T.ink, fontSize: 17 }}>{dayLabel(r.post_date)}</div>
              <div style={{ color: st.color, fontWeight: 700, fontSize: 14 }}>{st.label}</div>
            </div>
            <div style={{ color: T.inkMute, fontSize: 14, marginTop: 2 }}>
              <b style={{ color: pageLook(r).color }}>{PAGES[r.page] || PAGES.reelintel}</b> · {CHANNELS[r.channel] || r.channel} · {KINDS[r.kind] || r.kind}{r.title ? ` · ${r.title}` : ''}{r.created_by ? ` · added by ${r.created_by}` : ' · drafted by Claude'}
            </div>
            <div style={{ whiteSpace: 'pre-wrap', color: T.ink, fontSize: 16, lineHeight: 1.5, marginTop: 12, padding: 12, background: T.oceanDeep, borderRadius: 8, overflowWrap: 'anywhere' }}>{r.body}</div>
            {r.video_url && <video src={r.video_url} controls playsInline style={{ display: 'block', maxWidth: 300, maxHeight: 420, borderRadius: 8, marginTop: 10 }} />}
            {!r.video_url && photosOf(r).length > 0 && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                {photosOf(r).map((u) => <img key={u} src={u} alt="" style={{ display: 'block', maxWidth: photosOf(r).length > 1 ? 'calc(50% - 4px)' : '100%', maxHeight: 360, borderRadius: 8, border: `1px solid ${T.cardEdge}` }} />)}
              </div>
            )}
            {r.link && <div style={{ fontSize: 14, marginTop: 8, overflowWrap: 'anywhere' }}><span style={{ color: T.inkMute }}>Link: </span><a href={r.link} target="_blank" rel="noreferrer" style={{ color: T.brass }}>{r.link}</a></div>}
            {r.image_note && <div style={{ fontSize: 14, marginTop: 4, color: T.inkMute }}>Graphic note: {r.image_note}</div>}
            {r.notes && <div style={{ fontSize: 14, marginTop: 4, color: T.inkMute }}>Notes: {r.notes}</div>}
            {(r.status === 'approved' || r.status === 'posted') && r.approved_by && <div style={{ fontSize: 13, marginTop: 6, color: T.inkMute }}>Approved by {r.approved_by}{r.approved_at ? ` on ${when(r.approved_at)}` : ''}</div>}
            {r.status === 'approved' && <div style={{ fontSize: 13, marginTop: 2, color: T.inkMute }}>Posts automatically {dayLabel(r.post_date)} at 8:03 AM Central</div>}
            {r.posted_at && <div style={{ fontSize: 13, marginTop: 2, color: T.inkMute }}>Posted {when(r.posted_at)}</div>}
            {r.posted_url && <div style={{ fontSize: 14, marginTop: 4 }}><a href={r.posted_url} target="_blank" rel="noreferrer" style={{ color: T.brass }}>See the post</a></div>}
            {r.status === 'posted' && <StatsRow stats={r.stats} at={r.stats_at} />}
            {oneStateLinkProblem(r) && r.status !== 'posted' && (
              <div style={{ marginTop: 10, padding: 10, borderRadius: 8, border: `1px solid ${T.closed}`, color: T.closed, fontSize: 14 }}>{oneStateLinkProblem(r)}</div>
            )}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
              {r.status === 'draft' && canApprove && <GhostButton disabled={busy || !!oneStateLinkProblem(r)} onClick={() => setStatus(r, 'approved')}>Approve</GhostButton>}
              {r.status === 'approved' && canApprove && <GhostButton disabled={busy} onClick={() => setStatus(r, 'draft')} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Take back approval</GhostButton>}
              {r.status === 'approved' && (
                <GhostButton disabled={busy} onClick={() => {
                  const url = window.prompt('Paste the link to the published post (or leave blank):') ?? null;
                  if (url !== null) setStatus(r, 'posted', { posted_url: url.trim() || null });
                }}>Mark as posted</GhostButton>
              )}
              {r.status !== 'posted' && <GhostButton disabled={busy} onClick={() => { setErr(''); setEdit({ ...r, link: r.link || '', image_url: r.image_url || '', image_urls: photosOf(r), video_url: r.video_url || '', image_note: r.image_note || '', notes: r.notes || '', _orig: { ...r } }); }} style={{ borderColor: T.cardEdge, color: T.ink }}>Edit</GhostButton>}
              {r.status === 'draft' && <GhostButton disabled={busy} onClick={() => setStatus(r, 'skipped')} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Skip</GhostButton>}
              {r.status !== 'posted' && <GhostButton disabled={busy} onClick={() => remove(r)} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Delete</GhostButton>}
            </div>
          </Card>
        );
      })}

      {/* Analytics last: the post you opened shows right under the
          calendar (Rob, 2026-12-18). */}
      <PostAnalytics rows={rows} />

    </div>
  );
}


/* ---- post analytics (Rob, 2026-12-08: "analytics for the posts, not
   just the ads"). The numbers come from Meta every 3 hours (ads-sync ->
   marketing_posts.stats), each Page read with its own key. ---------- */
const STAT_COLS = [['reach', 'Reach'], ['reactions', 'Reactions'], ['comments', 'Comments'], ['shares', 'Shares'], ['clicks', 'Clicks']];
const fmtN = (v) => (v == null ? '—' : Number(v).toLocaleString());

function StatsRow({ stats, at }) {
  if (!stats) return <div style={{ fontSize: 13, marginTop: 8, color: T.inkMute }}>Numbers arrive within 3 hours of posting.</div>;
  if (stats.error) return <div style={{ fontSize: 13, marginTop: 8, color: T.warn }}>Facebook did not give numbers: {stats.error}</div>;
  return (
    <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 10 }}>
      {STAT_COLS.map(([k, label]) => (
        <div key={k}><div style={{ fontSize: 11, color: T.inkMute, textTransform: 'uppercase', letterSpacing: 0.5 }}>{label}</div>
          <div style={{ fontSize: 18, fontWeight: 800, color: T.ink }}>{fmtN(stats[k])}</div></div>
      ))}
      {at && <div style={{ fontSize: 12, color: T.inkMute, alignSelf: 'flex-end' }}>as of {new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>}
    </div>
  );
}

function PostAnalytics({ rows }) {
  const posted = rows.filter((r) => r.status === 'posted').sort((a, b) => (a.post_date < b.post_date ? 1 : -1)).slice(0, 30);
  if (!posted.length) return null;
  const tot = (page) => STAT_COLS.reduce((o, [k]) => ({ ...o, [k]: posted.filter((r) => (r.page || 'reelintel') === page).reduce((a, r) => a + (Number(r.stats?.[k]) || 0), 0) }), {});
  const cell = { padding: '7px 8px', borderBottom: `1px solid ${T.cardEdge}`, fontSize: 13.5, color: T.ink, textAlign: 'right', whiteSpace: 'nowrap' };
  return (
    <Card>
      <SectionLabel>Post analytics</SectionLabel>
      <div style={{ color: T.inkMute, fontSize: 13, margin: '4px 0 10px' }}>Every published post, from Facebook. Updated every 3 hours.</div>
      <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', marginBottom: 12 }}>
        {[['reelintel', 'ReelIntel Page'], ['harper', 'Harper Wells Page']].map(([pg, name]) => {
          const t = tot(pg);
          return (
            <div key={pg} style={{ fontSize: 13.5, color: T.inkSoft }}>
              <b style={{ color: T.ink }}>{name}</b>: {fmtN(t.reach)} reach · {fmtN(t.reactions)} reactions · {fmtN(t.comments)} comments · {fmtN(t.clicks)} clicks
            </div>
          );
        })}
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 620 }}>
          <thead><tr>
            <th style={{ ...cell, textAlign: 'left', color: T.inkMute, fontWeight: 700 }}>Post</th>
            {STAT_COLS.map(([k, l]) => <th key={k} style={{ ...cell, color: T.inkMute, fontWeight: 700 }}>{l}</th>)}
          </tr></thead>
          <tbody>
            {posted.map((r) => (
              <tr key={r.id}>
                <td style={{ ...cell, textAlign: 'left', whiteSpace: 'normal' }}>
                  <span style={{ color: T.inkMute }}>{r.post_date.slice(5)} · {r.page === 'harper' ? 'Harper' : 'ReelIntel'} · </span>
                  {r.posted_url ? <a href={r.posted_url} target="_blank" rel="noreferrer" style={{ color: T.ink }}>{r.title || 'Post'}</a> : (r.title || 'Post')}
                </td>
                {STAT_COLS.map(([k]) => <td key={k} style={cell}>{r.stats?.error ? '!' : fmtN(r.stats?.[k])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/* ---- the yellow newsletter card ------------------------------------- */
function NewsletterCard({ day, n, WATER, onClose, onSaved }) {
  const [file, setFile] = useState(null);
  const [headline, setHeadline] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const label = new Date(day + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
  const statusText = { sent: 'Sent', approved: 'Approved, sends Monday 6 AM', draft: 'Needs your approval (admin > Weekly)', blocked: 'Held', discarded: 'Discarded' };
  const field = { width: '100%', boxSizing: 'border-box', background: T.oceanDeep, color: T.ink, border: `1px solid ${T.cardEdge}`, borderRadius: 8, padding: 10, fontSize: 15, fontFamily: 'inherit' };
  const save = async () => {
    // A feature already written for this week (e.g. an app ad or a
    // heads-up Claude drafted): a photo with no headline replaces only its
    // picture and keeps its words, label and button (Rob, 2026-12-18).
    const imageOnly = !!(file && !headline.trim() && n.spot && n.spot.used_week === n.wk);
    if (!file || (!headline.trim() && !imageOnly)) { setMsg('Add a photo and a headline.'); return; }
    if (file.size > 10 * 1024 * 1024) { setMsg('That picture is over 10 MB.'); return; }
    setBusy(true); setMsg('');
    const c = client();
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const name = `newsletter/pb-${n.wk}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const up = await c.storage.from('marketing').upload(name, file, { contentType: file.type || undefined, upsert: false });
    if (up.error) { setBusy(false); setMsg(`Photo did not upload: ${up.error.message}`); return; }
    const url = c.storage.from('marketing').getPublicUrl(name).data.publicUrl;
    if (imageOnly) {
      const { error: ue } = await c.from('newsletter_spotlight').update({ image_url: url }).eq('id', n.spot.id);
      setBusy(false);
      if (ue) { setMsg(`Not saved: ${ue.message}`); return; }
      setFile(null);
      setMsg('Picture replaced; the words stay. Editions not yet approved pick it up at the next build.');
      onSaved();
      return;
    }
    const { error } = await c.from('newsletter_spotlight').insert({
      image_url: url, alt: headline.trim(), headline: headline.trim(), body: body.trim(), used_week: n.wk,
    });
    if (error) { setBusy(false); setMsg(`Not saved: ${error.message}`); return; }
    /* The same PB drafts that Friday's posts (Rob, 2026-12-08): ReelIntel's
       featured catch with the photo, and Harper's congrats. A placeholder
       "NEEDS YOUR CATCH" draft that day is filled in; an existing real post
       is left alone. Drafts only - Rob approves. */
    const friday = (() => { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 4); return d.toISOString().slice(0, 10); })();
    const h = headline.trim(), b = body.trim();
    const reelBody = `New PB! 🎣\n\n${h}${b ? `\n\n${b}` : ''}\n\nSend us yours and we may feature it here and in Monday's newsletter.\n\n📬 Want regulation alerts for your water every Monday? Free, for the state you fish: https://reelintel.ai/alerts`;
    const harperBody = `Huge congrats! 🎣 ${h}${b ? `\n\n${b}` : ''}\n\nSend me your catches and I'll share the best ones here.`;
    const { data: sameDay } = await c.from('marketing_posts').select('id, page, kind, status, title').eq('post_date', friday).eq('kind', 'catch');
    const placeholder = (sameDay || []).find((r) => r.page !== 'harper' && r.status === 'draft' && /NEEDS YOUR CATCH/i.test(r.title || ''));
    const realReel = (sameDay || []).find((r) => r.page !== 'harper' && !/NEEDS YOUR CATCH/i.test(r.title || ''));
    const realHarper = (sameDay || []).find((r) => r.page === 'harper');
    let drafted = 0;
    if (placeholder) {
      const { error: e1 } = await c.from('marketing_posts').update({ title: `Featured catch: ${h}`, body: reelBody, image_url: url, image_urls: [url], link: 'https://reelintel.ai/alerts' }).eq('id', placeholder.id);
      if (!e1) drafted++;
    } else if (!realReel) {
      const { error: e1 } = await c.from('marketing_posts').insert({ post_date: friday, page: 'reelintel', channel: 'facebook_instagram', kind: 'catch', status: 'draft', title: `Featured catch: ${h}`, body: reelBody, image_url: url, image_urls: [url], link: 'https://reelintel.ai/alerts' });
      if (!e1) drafted++;
    }
    if (!realHarper) {
      const { error: e2 } = await c.from('marketing_posts').insert({ post_date: friday, page: 'harper', channel: 'facebook', kind: 'catch', status: 'draft', title: `Harper: congrats, ${h}`, body: harperBody, image_url: url, image_urls: [url] });
      if (!e2) drafted++;
    }
    setBusy(false);
    setFile(null); setHeadline(''); setBody('');
    setMsg(`Saved. Editions not yet approved pick it up at the next build (Sunday 6 PM or Monday 5:45 AM).${drafted ? ` ${drafted} Facebook post${drafted === 1 ? '' : 's'} drafted for Friday ${friday.slice(5)} - approve ${drafted === 1 ? 'it' : 'them'} in the calendar.` : ''}`);
    onSaved();
  };
  return (
    <Card style={{ borderLeft: `4px solid ${T.warn}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'baseline' }}>
        <div style={{ fontWeight: 800, color: T.ink, fontSize: 17 }}>✉ Newsletter for {label}</div>
        <GhostButton onClick={onClose} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Close</GhostButton>
      </div>
      <div style={{ marginTop: 8, fontSize: 14, color: T.inkSoft, lineHeight: 1.6 }}>
        {n.eds.length
          ? n.eds.map((e) => <div key={e.jurisdiction_id}>{WATER[e.jurisdiction_id] || e.jurisdiction_id}: {statusText[e.status] || e.status}{e.status === 'sent' && e.recipient_count != null ? ` to ${e.recipient_count}` : ''}</div>)
          : <div>Not built yet. Drafts build Sunday 6 PM; you approve each in admin &gt; Weekly; approved ones send Monday 6 AM.</div>}
      </div>
      <div style={{ marginTop: 12, fontWeight: 700, color: T.ink }}>Featured PB</div>
      {n.spot ? (
        <div style={{ marginTop: 6 }}>
          <img src={/^https?:/.test(n.spot.image_url) ? n.spot.image_url : `https://www.reelintel.ai/brand/${n.spot.image_url}`} alt="" style={{ display: 'block', maxWidth: '100%', maxHeight: 260, borderRadius: 8 }} />
          {n.spot.label && <div style={{ fontSize: 12, color: T.warn, marginTop: 6, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 1 }}>{n.spot.label}</div>}
          <div style={{ fontSize: 14, color: T.ink, marginTop: 6, fontWeight: 700 }}>{n.spot.headline}</div>
          <div style={{ fontSize: 13.5, color: T.inkSoft }}>{n.spot.body}</div>
        </div>
      ) : <div style={{ fontSize: 14, color: T.warn, marginTop: 4 }}>No PB photo for this week yet. The email sends without one.</div>}
      {day >= new Date().toISOString().slice(0, 10) || n.status !== 'sent' ? (
        <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
          <div style={{ fontSize: 13, color: T.inkMute }}>{n.spot && n.spot.used_week === n.wk ? 'Replace the picture only: choose a photo and leave the headline empty. Or write a headline to replace the whole thing:' : n.spot ? 'Replace it:' : 'Add one:'}</div>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          <input style={field} placeholder="Headline, e.g. Rob's 70-inch wahoo — a new PB" value={headline} onChange={(e) => setHeadline(e.target.value)} />
          <textarea style={{ ...field, minHeight: 80 }} placeholder="One or two lines: size, where, how, when. Congrats!" value={body} onChange={(e) => setBody(e.target.value)} />
          <div><GhostButton disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save PB photo'}</GhostButton></div>
        </div>
      ) : null}
      {msg && <div style={{ fontSize: 13.5, marginTop: 8, color: T.inkSoft }}>{msg}</div>}
    </Card>
  );
}
