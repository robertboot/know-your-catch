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

const KINDS = { season: 'Season change', keep: 'Can I keep it?', catch: 'Featured catch', other: 'Other' };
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
const blank = (date) => ({ post_date: date || iso(new Date()), page: 'reelintel', channel: 'facebook_instagram', kind: 'other', title: '', body: '', link: '', image_url: '', image_note: '', notes: '' });

// The fields the edit form can change.
const EDITABLE = ['post_date', 'page', 'channel', 'kind', 'title', 'body', 'link', 'image_url', 'image_note', 'notes'];
const norm = (v) => (v == null ? '' : String(v).trim() === '' ? '' : v);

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
    setEdit((e) => ({ ...e, image_url: data.publicUrl }));
  };

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    const c = client();
    if (!c) { setErr('No Supabase client.'); setLoading(false); return; }
    const { data: sess } = await c.auth.getSession();
    setMe((sess?.session?.user?.email || '').toLowerCase());
    const { data, error } = await c.from('marketing_posts').select('*').order('post_date', { ascending: true }).limit(400);
    if (error) setErr(error.message); else setRows(data || []);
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

  /* Save ONLY what was changed in this form, and never over a newer change.
     On 2026-12-01 Rob opened a post to attach a graphic; while the form
     was open the wording and link were corrected; pressing Save wrote the
     whole old form back and undid the correction. A form is a copy of
     the post as it was when opened. So: only the fields Rob actually
     touched are sent, and if one of THOSE fields was changed by someone
     else in the meantime, nothing is saved and he is told which. */
  const save = async () => {
    if (!edit.body.trim()) { setErr('The post needs some words.'); return; }
    setBusy(true); setErr('');
    const c = client();
    const now = {
      post_date: edit.post_date, page: edit.page || 'reelintel', channel: edit.channel, kind: edit.kind, title: (edit.title || '').trim(),
      body: edit.body, link: edit.link?.trim() || null, image_url: edit.image_url || null,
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
      const names = { body: 'the words', link: 'the link', image_url: 'the graphic', post_date: 'the date', title: 'the short name', channel: 'where it goes', kind: 'the kind', image_note: 'the graphic note', notes: 'the notes' };
      setBusy(false);
      setErr(`Not saved. While you had this open, someone else changed ${clash.map((k) => names[k] || k).join(' and ')}. Tap Cancel, open the post again to see the latest, then make your change.`);
      return;
    }
    const patch = Object.fromEntries(changed.map((k) => [k, now[k]]));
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
              <span style={small}>Graphic (optional)</span>
              {edit.image_url && (
                <div style={{ marginBottom: 8 }}>
                  <img src={edit.image_url} alt="" style={{ display: 'block', maxWidth: '100%', maxHeight: 280, borderRadius: 8, border: `1px solid ${T.cardEdge}` }} />
                </div>
              )}
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <label style={{ border: `1.5px solid ${T.brass}`, color: T.brass, padding: '10px 14px', borderRadius: 6, fontSize: 16, fontWeight: 600, cursor: 'pointer' }}>
                  {uploading ? 'Uploading…' : (edit.image_url ? 'Replace graphic' : 'Choose a graphic')}
                  <input type="file" accept="image/jpeg,image/png,image/webp,image/heic" style={{ display: 'none' }} disabled={uploading}
                    onChange={(e) => { pickImage(e.target.files?.[0]); e.target.value = ''; }} />
                </label>
                {edit.image_url && <GhostButton onClick={() => setEdit({ ...edit, image_url: '' })} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Remove</GhostButton>}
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
              <div key={key} onClick={() => { setOpenId(null); setErr(''); setEdit(blank(key)); }}
                style={{
                  minHeight: 84, padding: 4, borderRadius: 8, cursor: 'pointer', minWidth: 0,
                  background: T.oceanDeep, opacity: inMonth ? 1 : 0.4,
                  border: `1px solid ${key === today ? T.brass : T.cardEdge}`,
                }}>
                <div style={{ fontSize: 13, fontWeight: key === today ? 800 : 500, color: key === today ? T.brass : T.inkMute, textAlign: 'right' }}>{d.getDate()}</div>
                {posts.map((r) => {
                  const st = STATUS[r.status] || STATUS.draft;
                  return (
                    <div key={r.id} title={`${st.label} — ${r.title || KINDS[r.kind]}`}
                      onClick={(e) => { e.stopPropagation(); setEdit(null); setErr(''); setOpenId(r.id === openId ? null : r.id); }}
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

      {!edit && !open && !loading && (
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
            {r.image_url && <img src={r.image_url} alt="" style={{ display: 'block', maxWidth: '100%', maxHeight: 360, borderRadius: 8, marginTop: 10, border: `1px solid ${T.cardEdge}` }} />}
            {r.link && <div style={{ fontSize: 14, marginTop: 8, overflowWrap: 'anywhere' }}><span style={{ color: T.inkMute }}>Link: </span><a href={r.link} target="_blank" rel="noreferrer" style={{ color: T.brass }}>{r.link}</a></div>}
            {r.image_note && <div style={{ fontSize: 14, marginTop: 4, color: T.inkMute }}>Graphic note: {r.image_note}</div>}
            {r.notes && <div style={{ fontSize: 14, marginTop: 4, color: T.inkMute }}>Notes: {r.notes}</div>}
            {(r.status === 'approved' || r.status === 'posted') && r.approved_by && <div style={{ fontSize: 13, marginTop: 6, color: T.inkMute }}>Approved by {r.approved_by}{r.approved_at ? ` on ${when(r.approved_at)}` : ''}</div>}
            {r.status === 'approved' && <div style={{ fontSize: 13, marginTop: 2, color: T.inkMute }}>Posts automatically {dayLabel(r.post_date)} at 8:03 AM Central</div>}
            {r.posted_at && <div style={{ fontSize: 13, marginTop: 2, color: T.inkMute }}>Posted {when(r.posted_at)}</div>}
            {r.posted_url && <div style={{ fontSize: 14, marginTop: 4 }}><a href={r.posted_url} target="_blank" rel="noreferrer" style={{ color: T.brass }}>See the post</a></div>}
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
              {r.status !== 'posted' && <GhostButton disabled={busy} onClick={() => { setErr(''); setEdit({ ...r, link: r.link || '', image_url: r.image_url || '', image_note: r.image_note || '', notes: r.notes || '', _orig: { ...r } }); }} style={{ borderColor: T.cardEdge, color: T.ink }}>Edit</GhostButton>}
              {r.status === 'draft' && <GhostButton disabled={busy} onClick={() => setStatus(r, 'skipped')} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Skip</GhostButton>}
              {r.status !== 'posted' && <GhostButton disabled={busy} onClick={() => remove(r)} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Delete</GhostButton>}
            </div>
          </Card>
        );
      })}

    </div>
  );
}
