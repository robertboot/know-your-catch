/* Content calendar — every post ReelIntel plans to put in public.

   Rob asked for one place to add, edit and approve marketing content
   (2026-12-01). The rule this screen enforces is the one he set: a post
   goes out only after he has approved those exact words. Claude drafts
   most of them from the verified regulation data; Harper publishes an
   approved post as written and marks it posted here.

   The database holds the line, not this screen: only Robert's sign-in
   can approve, an approved post that someone else edits becomes a draft
   again, and only an approved post can be marked posted
   (marketing_posts_guard, supabase/marketing-posts.sql). */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { T } from '../theme.js';
import { Card, GhostButton, SectionLabel } from '../components.jsx';
import { client } from '../supabase-client.js';

const KINDS = { season: 'Season change', keep: 'Can I keep it?', catch: 'Featured catch', other: 'Other' };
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
const blank = () => ({ post_date: iso(new Date()), channel: 'facebook_instagram', kind: 'other', title: '', body: '', link: '', image_url: '', image_note: '', notes: '' });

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
  const [busy, setBusy] = useState(false);
  const [showOld, setShowOld] = useState(false);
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
  const today = iso(new Date());
  const shown = useMemo(() => rows.filter((r) => showOld || r.post_date >= today || r.status === 'draft' || r.status === 'approved'), [rows, showOld, today]);
  const waiting = rows.filter((r) => r.status === 'draft').length;

  const save = async () => {
    if (!edit.body.trim()) { setErr('The post needs some words.'); return; }
    setBusy(true); setErr('');
    const c = client();
    const fields = {
      post_date: edit.post_date, channel: edit.channel, kind: edit.kind, title: edit.title.trim(),
      body: edit.body, link: edit.link?.trim() || null, image_url: edit.image_url || null,
      image_note: edit.image_note?.trim() || null,
      notes: edit.notes?.trim() || null,
    };
    const q = edit.id ? c.from('marketing_posts').update(fields).eq('id', edit.id) : c.from('marketing_posts').insert(fields);
    const { error } = await q;
    setBusy(false);
    if (error) { setErr(error.message); return; }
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
    if (error) setErr(error.message);
    load();
  };

  return (
    <div style={{ display: 'grid', gap: 14, maxWidth: 820 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <SectionLabel>Content calendar</SectionLabel>
          <div style={{ color: T.inkMute, fontSize: 15, marginTop: 4 }}>
            {waiting ? `${waiting} post${waiting === 1 ? '' : 's'} waiting for your approval.` : 'Nothing is waiting for approval.'}
            {' '}Nothing is posted until it is approved here.
          </div>
        </div>
        <GhostButton onClick={() => setEdit(blank())}>+ Add a post</GhostButton>
      </div>

      {err && <Card style={{ borderColor: T.closed, color: T.closed }}>{err}</Card>}

      {edit && (
        <Card>
          <SectionLabel>{edit.id ? 'Edit post' : 'New post'}</SectionLabel>
          <div style={{ display: 'grid', gap: 12, marginTop: 12 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
              <label><span style={small}>Date it goes out</span>
                <input type="date" style={field} value={edit.post_date} onChange={(e) => setEdit({ ...edit, post_date: e.target.value })} /></label>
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
      {!loading && !shown.length && <Card style={{ color: T.inkMute }}>No posts planned yet. Add one, or Claude will add drafts here for you to approve.</Card>}

      {shown.map((r) => {
        const st = STATUS[r.status] || STATUS.draft;
        return (
          <Card key={r.id}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'baseline' }}>
              <div style={{ fontWeight: 700, color: T.ink, fontSize: 17 }}>{dayLabel(r.post_date)}</div>
              <div style={{ color: st.color, fontWeight: 700, fontSize: 14 }}>{st.label}</div>
            </div>
            <div style={{ color: T.inkMute, fontSize: 14, marginTop: 2 }}>
              {CHANNELS[r.channel] || r.channel} · {KINDS[r.kind] || r.kind}{r.title ? ` · ${r.title}` : ''}{r.created_by ? ` · added by ${r.created_by}` : ' · drafted by Claude'}
            </div>
            <div style={{ whiteSpace: 'pre-wrap', color: T.ink, fontSize: 16, lineHeight: 1.5, marginTop: 12, padding: 12, background: T.oceanDeep, borderRadius: 8, overflowWrap: 'anywhere' }}>{r.body}</div>
            {r.image_url && <img src={r.image_url} alt="" style={{ display: 'block', maxWidth: '100%', maxHeight: 360, borderRadius: 8, marginTop: 10, border: `1px solid ${T.cardEdge}` }} />}
            {r.link && <div style={{ fontSize: 14, marginTop: 8, overflowWrap: 'anywhere' }}><span style={{ color: T.inkMute }}>Link: </span><a href={r.link} target="_blank" rel="noreferrer" style={{ color: T.brass }}>{r.link}</a></div>}
            {r.image_note && <div style={{ fontSize: 14, marginTop: 4, color: T.inkMute }}>Graphic note: {r.image_note}</div>}
            {r.notes && <div style={{ fontSize: 14, marginTop: 4, color: T.inkMute }}>Notes: {r.notes}</div>}
            {r.status === 'approved' && <div style={{ fontSize: 13, marginTop: 6, color: T.inkMute }}>Approved by {r.approved_by || '—'}</div>}
            {r.posted_url && <div style={{ fontSize: 14, marginTop: 4 }}><a href={r.posted_url} target="_blank" rel="noreferrer" style={{ color: T.brass }}>See the post</a></div>}
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
              {r.status === 'draft' && canApprove && <GhostButton disabled={busy} onClick={() => setStatus(r, 'approved')}>Approve</GhostButton>}
              {r.status === 'approved' && canApprove && <GhostButton disabled={busy} onClick={() => setStatus(r, 'draft')} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Take back approval</GhostButton>}
              {r.status === 'approved' && (
                <GhostButton disabled={busy} onClick={() => {
                  const url = window.prompt('Paste the link to the published post (or leave blank):') ?? null;
                  if (url !== null) setStatus(r, 'posted', { posted_url: url.trim() || null });
                }}>Mark as posted</GhostButton>
              )}
              {r.status !== 'posted' && <GhostButton disabled={busy} onClick={() => { setErr(''); setEdit({ ...r, link: r.link || '', image_url: r.image_url || '', image_note: r.image_note || '', notes: r.notes || '' }); }} style={{ borderColor: T.cardEdge, color: T.ink }}>Edit</GhostButton>}
              {r.status === 'draft' && <GhostButton disabled={busy} onClick={() => setStatus(r, 'skipped')} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Skip</GhostButton>}
              {r.status !== 'posted' && <GhostButton disabled={busy} onClick={() => remove(r)} style={{ borderColor: T.cardEdge, color: T.inkMute }}>Delete</GhostButton>}
            </div>
          </Card>
        );
      })}

      <div>
        <GhostButton onClick={() => setShowOld((v) => !v)} style={{ borderColor: T.cardEdge, color: T.inkMute }}>
          {showOld ? 'Hide past posts' : 'Show past posts'}
        </GhostButton>
      </div>
    </div>
  );
}
