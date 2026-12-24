'use client';

import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/app/ui/icons';
import { Pf, handleText, platformLabel } from '@/app/ui/platform';
import { MediaView } from '@/app/ui/media-view';
import { RepeatFields } from '@/app/ui/repeat-fields';
import { MEDIA_ACCEPT, prepareMedia, uploadMedia } from '@/lib/upload-client';
import { withCredit } from '@/lib/music';
import { countFor, findUrls, fits, measureLength, type LengthUnit } from '@sentstamp/connectors/thread';
import { handlesFor, resolveTags, taggedNames, tagKey, type TaggedPerson } from '@sentstamp/connectors/tags';
import { AUTO, editPart, resolveSplit, ruleOf, savedSplit, setNumbered, splitRule, type SplitState } from '@/lib/auto-split';
import { brokenLines, cutShort, followMain, leavesLinksOut, matchedText, wordingOf, type Reworded } from '@/lib/match-wording';
import { askReworded } from '../ask-reworded';
import { startingAccounts } from '@/lib/starting-accounts';
import { RepliesPanel, type ComposerReplies } from './replies-panel';
import { FollowUpPanel } from './follow-up-panel';
import type { FollowUpAsk } from '@/lib/follow-up-shared';
import { createPostAction, revisePostAction, type ComposeState } from './actions';
import { MusicDialog, type MusicResult, type MusicSettings } from './music-panel';

const CHANGED = 'You changed the words while the link was being taken out, so yours were kept. Press it again when you’re ready.';

export interface ComposerAccount {
  id: string; label: string; platform: string; handle: string;
  /** This account's own caption limit and how the platform counts it; null where the post type takes no words. */
  max: number | null; unit: LengthUnit | null; maxBytes?: number;
  auto: boolean;
  /** A post too long for this account can go out as a thread (replies to itself). */
  threads: boolean;
  /** Marked "On for new posts" on the Accounts page: a new post starts with it ticked. */
  onForNew: boolean;
}
/** Platforms where a link can be moved into a reply. */
const LINK_REPLY = new Set(['x', 'bluesky', 'threads']);
export interface LibraryPhoto { id: string; url: string; alt: string | null; video?: boolean; name?: string }

interface Photo {
  key: string; preview: string; alt: string; assetId?: string; error?: string; video?: boolean;
  /** The video before music was mixed in, kept so the music can be changed or taken off again. */
  original?: { preview: string; assetId: string };
  music?: { label: string; credit: string | null; settings: MusicSettings };
  /** Set while a mixed video uploads; an upload that finishes after the music changed again is ignored. */
  mixId?: string;
}

const revoke = (url: string | undefined) => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url); };

// Which original a mixed video came from, kept in this browser so a reopened draft can still change or take
// off its music instead of mixing a second song over the first.
interface MusicLink { originalAssetId: string; label: string; credit: string | null; settings: MusicSettings }
const linkKey = (mixedAssetId: string) => `oyp.music.v1.${mixedAssetId}`;
function saveLink(mixedAssetId: string, link: MusicLink) {
  try { localStorage.setItem(linkKey(mixedAssetId), JSON.stringify(link)); } catch { /* private mode: the link is only lost */ }
}
function readLink(mixedAssetId: string): MusicLink | null {
  try {
    const v = JSON.parse(localStorage.getItem(linkKey(mixedAssetId)) ?? 'null') as MusicLink | null;
    return v && typeof v.originalAssetId === 'string' && v.settings ? v : null;
  } catch {
    return null;
  }
}

export interface ComposerInitial {
  /** The post's own accounts; left out when it starts with none of its own (then "On for new posts" applies). */
  caption: string; picked?: string[]; overrides: Record<string, string>; photos: LibraryPhoto[]; label: string;
  pins?: Record<string, PinFields>;
  /** Saved threads, by account. */
  threads?: Record<string, string[]>;
  /** An Instagram trial reel: shown to non-followers first (migration 0070). */
  trialReel?: 'manual' | 'auto' | null;
}

/** A Pin's board, title and link, per Pinterest account. */
export interface PinFields { boardId: string; title: string; link: string }
/** The boards of each automatic Pinterest account, read live from Pinterest; null when they could not be read. */
export type PinBoards = Record<string, { id: string; name: string }[] | null>;

const MAX_PHOTOS = 10; // the most any platform takes here; the server checks each platform's own limit

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter() : null;
const graphemes = (s: string) => (segmenter ? [...segmenter.segment(s)].map((g) => g.segment) : [...s]);

const fmt = (n: number) => n.toLocaleString('en-US');
const NO_PEOPLE: TaggedPerson[] = [];
/** The date and time right now, plus some minutes, as the business's own clock reads it. */
function clock(tz: string, plusMinutes: number): { date: string; time: string } {
  const at = new Date(Date.now() + plusMinutes * 60_000);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  return { date, time };
}
const plusDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export function Composer({ workspaceId, business, color, accounts, library, labels, today, start, timezone, childConsent, needsApproval, initial, edit, submissionKey, boards = {}, replies, people = NO_PEOPLE, followUp }: {
  workspaceId: string; business: string; color: string; accounts: ComposerAccount[]; library: LibraryPhoto[]; labels: string[];
  /** The business's People list: who can be tagged as @[Name], with each one's handle per platform. */
  people?: TaggedPerson[];
  boards?: PinBoards;
  today: string; timezone: string; childConsent: boolean;
  /** The date and time the form opens with. */
  start: { date: string; time: string };
  /** True when this person's posts wait for someone else's yes. */
  needsApproval: boolean;
  initial?: ComposerInitial;
  /** Editing a post that has not gone out: everything about it can change. */
  edit?: { postId: string; hasTime: boolean; waiting?: boolean };
  /** A new post: made once per page load, so sending the same repeating post twice opens the first one. */
  submissionKey?: string;
  /** Own Your Replies, when it is switched on (new posts only; an offer is changed on the post's page). */
  replies?: ComposerReplies;
  /** Follow-up reply (migration 0072), for owners and admins only: what is saved on the post so far. */
  followUp?: { initial: FollowUpAsk | null };
}) {
  const save = useMemo(
    () => (edit ? revisePostAction.bind(null, workspaceId, edit.postId) : createPostAction.bind(null, workspaceId)),
    [workspaceId, edit],
  );
  const [state, action, pending] = useActionState<ComposeState, FormData>(save, { errors: [] });
  const [caption, setCaption] = useState(initial?.caption ?? '');
  const [picked, setPicked] = useState<Set<string>>(() => new Set(startingAccounts(accounts, initial?.picked)));
  const [overrides, setOverrides] = useState<Record<string, string>>(initial?.overrides ?? {});
  // Lines reworded for X because their link was part of the sentence, and what to tell the person about it.
  const [reworded, setReworded] = useState<Reworded>({});
  const [rewording, setRewording] = useState(false);
  const [rewordNote, setRewordNote] = useState<string | null>(null);
  /** The main words this check already stopped a save for; saving again keeps whatever X says by then. */
  const shownCut = useRef<string | null>(null);
  const [pins, setPins] = useState<Record<string, PinFields>>(initial?.pins ?? {});
  const [trial, setTrial] = useState<string>(initial?.trialReel ?? '');
  const pinFor = (id: string): PinFields => pins[id] ?? { boardId: '', title: '', link: '' };
  const setPin = (id: string, change: Partial<PinFields>) => setPins((p) => ({ ...p, [id]: { ...pinFor(id), ...change } }));
  const [tab, setTab] = useState<string>('all');
  const [splits, setSplits] = useState<Record<string, SplitState>>(() => Object.fromEntries(Object.entries(initial?.threads ?? {})
    .map(([id, parts]) => { const a = accounts.find((x) => x.id === id); return [id, savedSplit(parts, initial?.overrides[id] ?? initial?.caption ?? '', a ? splitRule(a, initial?.overrides[id] ?? initial?.caption ?? '', handlesFor(people, a.platform)) : null, a?.threads ?? false)]; })));
  const textBox = useRef<HTMLTextAreaElement>(null);
  // Controlled, because a form reset after a failed save would otherwise wipe the date and time.
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [photos, setPhotos] = useState<Photo[]>(() => (initial?.photos ?? []).map((p) => ({ key: p.id, preview: p.url, alt: p.alt ?? '', assetId: p.id, video: p.video })));
  const [dragging, setDragging] = useState(false);
  const [choosing, setChoosing] = useState<Set<string>>(new Set());
  const [musicFor, setMusicFor] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  // The latest photos, for code that finishes after an upload and would otherwise see the list as it was.
  const photosNow = useRef(photos);
  useEffect(() => { photosNow.current = photos; }, [photos]);
  // Which mix each video is waiting on, set at once so an upload that fails straight away still finds it.
  const activeMix = useRef(new Map<string, string>());

  const chosen = accounts.filter((a) => picked.has(a.id));
  const uploading = photos.some((p) => !p.assetId && !p.error);
  const ready = photos.filter((p) => p.assetId);
  const textFor = (id: string) => overrides[id] ?? caption;
  const activeAccount = tab === 'all' ? null : chosen.find((a) => a.id === tab) ?? null;
  const editing = activeAccount ? textFor(activeAccount.id) : caption;
  // The words as they go out on an account: each tagged @[Name] becomes that person's handle there, or their name.
  const handlesBy = useMemo(() => new Map(accounts.map((a) => [a.platform, handlesFor(people, a.platform)])), [accounts, people]);
  const wordsFor = (a: ComposerAccount, text = textFor(a.id)) => resolveTags(text, a.platform, handlesBy.get(a.platform));
  const known = new Set(people.map((p) => tagKey(p.name)));
  const unknownTags = taggedNames(editing).filter((n) => !known.has(tagKey(n)));
  const [tagPick, setTagPick] = useState('');
  /** Puts @[Name] where the cursor is in the box being edited. */
  function insertTag(name: string) {
    const box = textBox.current;
    const at = box ? box.selectionStart : editing.length;
    const end = box ? box.selectionEnd : editing.length;
    const before = editing.slice(0, at);
    const tag = `${before && !/\s$/.test(before) ? ' ' : ''}@[${name}] `;
    setText(before + tag + editing.slice(end));
    requestAnimationFrame(() => { box?.focus(); box?.setSelectionRange(at + tag.length, at + tag.length); });
  }

  useEffect(() => { if (state.errors.length) errorBox.current?.focus(); }, [state]);
  // A video from a saved draft or the library may be a mix made earlier in this browser. Mark its music (and put
  // its credit back) so a second song is never mixed over the first, and find its original again when the
  // library has it, so the music can be changed or taken off.
  const linked = useRef(new Set<string>());
  useEffect(() => {
    const found = photos.flatMap((p) => {
      if (!p.video || !p.assetId || p.music || p.mixId || linked.current.has(p.key)) return [];
      linked.current.add(p.key);
      const link = readLink(p.assetId);
      return link ? [{ key: p.key, link, source: library.find((l) => l.id === link.originalAssetId) }] : [];
    });
    if (!found.length) return;
    for (const f of found) swapCredit(f.key, null, f.link.credit);
    setPhotos((ps) => ps.map((p) => {
      const f = found.find((x) => x.key === p.key);
      if (!f) return p;
      const music = { label: f.link.label, credit: f.link.credit, settings: f.link.settings };
      return { ...p, music, original: f.source ? { preview: f.source.url, assetId: f.source.id } : undefined };
    }));
  }, [library, photos]);
  useEffect(() => { if (tab !== 'all' && !picked.has(tab)) setTab('all'); }, [picked, tab]);

  function setText(value: string) {
    setRewordNote(null);
    if (!activeAccount) {
      // An account that matches the main words with the link left out (X) keeps matching while they change.
      setOverrides((o) => Object.fromEntries(Object.entries(o).map(([id, own]) => [id, followMain(accounts.find((a) => a.id === id)?.platform ?? '', own, caption, value, reworded)])));
      return setCaption(value);
    }
    setOverrides((o) => ({ ...o, [activeAccount.id]: value }));
  }
  // A post too long for an account that takes threads is split live; see lib/auto-split.ts for the three modes.
  const splitOf = (a: ComposerAccount) => resolveSplit(textFor(a.id), splitRule(a, textFor(a.id), handlesBy.get(a.platform)), a.threads, splits[a.id]);
  // How each account's words compare with the main ones, and "Match the others", which puts them back.
  const compare = (a: ComposerAccount) => {
    const st = splits[a.id];
    return wordingOf(a.platform, caption, overrides[a.id], st?.mode === 'manual' ? st.parts : null, splitRule(a, textFor(a.id), handlesBy.get(a.platform)), reworded);
  };
  const different = chosen.filter((a) => compare(a).state === 'own');
  const matchable = different.filter((a) => compare(a).match !== null);
  // The words on screen now, for code that finishes after the model answers.
  const wordsNow = useRef({ caption, overrides, splits });
  useEffect(() => { wordsNow.current = { caption, overrides, splits }; }, [caption, overrides, splits]);
  /** False once anything these accounts say was changed since `was`: a late answer never replaces newer words. */
  const unchanged = (was: { caption: string; overrides: Record<string, string>; splits: Record<string, SplitState> }, list: ComposerAccount[]) =>
    wordsNow.current.caption === was.caption && list.every((a) => wordsNow.current.overrides[a.id] === was.overrides[a.id] && wordsNow.current.splits[a.id] === was.splits[a.id]);
  /** Rewords the sentences that break without their link; the caller keeps the answer (setReworded) once it uses it. Null when that didn't work or would leave X nothing to say. */
  async function reword(): Promise<Reworded | null> {
    let lines: Reworded | null = reworded;
    if (brokenLines(caption, reworded).length) {
      setRewording(true);
      const got = await askReworded(workspaceId, caption);
      setRewording(false);
      lines = got && { ...reworded, ...got };
    }
    return lines && matchedText('x', caption, lines) !== null ? lines : null;
  }
  async function matchOthers(list: ComposerAccount[]) {
    const linkless = list.find((a) => leavesLinksOut(a.platform));
    const broke = !!linkless && brokenLines(caption).length > 0;
    setRewordNote(null);
    const was = { caption, overrides, splits };
    const lines = linkless ? await reword() : reworded;
    if (!unchanged(was, list)) return setRewordNote(CHANGED);
    if (lines) setReworded(lines);
    if (!lines) setRewordNote(`The link is part of a sentence, and rewording it didn’t work just now. Write ${platformLabel(linkless!.platform)}’s words yourself, or try again.`);
    const matched = lines ? list : list.filter((a) => !leavesLinksOut(a.platform));
    const next = new Map(matched.map((a) => [a.id, wordingOf(a.platform, caption, overrides[a.id], null, null, lines ?? reworded).match]));
    setOverrides((o) => {
      const n = { ...o };
      for (const [id, text] of next) {
        // X keeps its copy even while it equals the main words, so a link typed there later doesn't reach it (followMain).
        if (text === caption && !leavesLinksOut(accounts.find((a) => a.id === id)?.platform ?? '')) delete n[id];
        else if (text !== null) n[id] = text;
      }
      return n;
    });
    setSplits((s) => ({ ...s, ...Object.fromEntries(matched.map((a) => [a.id, AUTO])) }));
    if (lines && broke) showReworded(linkless!);
  }
  function showReworded(a: ComposerAccount) {
    setTab(a.id);
    setRewordNote(`The link was part of a sentence, so ${platformLabel(a.platform)}’s words were reworded. Read them here and change what you like.`);
  }
  /** Stops a save that would send a sentence with a hole where its link was: rewords it and shows it first. */
  function checkCuts(e: React.FormEvent) {
    const cut = chosen.filter((a) => overrides[a.id] !== undefined && splits[a.id]?.mode !== 'manual' && cutShort(a.platform, caption, overrides[a.id]!, reworded));
    if (!cut.length || shownCut.current === caption) return;
    e.preventDefault();
    const was = { caption, overrides, splits };
    void reword().then((lines) => {
      if (!unchanged(was, cut)) return setRewordNote(`Not saved yet. ${CHANGED}`);
      shownCut.current = caption;
      if (lines) {
        setReworded(lines);
        setOverrides((o) => ({ ...o, ...Object.fromEntries(cut.map((a) => [a.id, wordingOf(a.platform, caption, null, null, null, lines).match ?? o[a.id]!])) }));
        showReworded(cut[0]!);
      } else {
        setTab(cut[0]!.id);
        setRewordNote(`Not saved yet: the link was part of a sentence, and rewording it didn’t work just now. Fix ${platformLabel(cut[0]!.platform)}’s words here, or save again to keep them as they are.`);
      }
      requestAnimationFrame(() => textBox.current?.focus());
    });
  }
  const setSplit = (id: string, change: (st: SplitState) => SplitState) => setSplits((s) => ({ ...s, [id]: change(s[id] ?? AUTO) }));
  /** Opens this account's own wording, ready to cut. With one account that is the main box. */
  function writeShorter(a: ComposerAccount) {
    setSplit(a.id, () => ({ ...AUTO, mode: 'off' }));
    if (chosen.length > 1) {
      setOverrides((o) => ({ ...o, [a.id]: o[a.id] ?? caption }));
      setTab(a.id);
    }
    requestAnimationFrame(() => textBox.current?.focus());
  }

  async function addFiles(files: File[]) {
    const room = MAX_PHOTOS - photos.length;
    const batch = files.filter((f) => f.type.startsWith('image/') || f.type.startsWith('video/') || /\.(heic|heif)$/i.test(f.name)).slice(0, Math.max(0, room))
      .map((file) => ({ file, key: crypto.randomUUID() }));
    setPhotos((ps) => [...ps, ...batch.map(({ file, key }) => ({ key, preview: URL.createObjectURL(file), alt: '', video: file.type.startsWith('video/') }))]);
    // One at a time keeps a phone on a slow connection from stalling every upload at once.
    for (const { file, key } of batch) {
      const update = (patch: Partial<Photo>) => setPhotos((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));
      try {
        update({ assetId: await uploadMedia(workspaceId, await prepareMedia(file)) });
      } catch (e) {
        update({ error: (e as Error).message });
      }
    }
  }
  function removePhoto(key: string) {
    const gone = photos.find((p) => p.key === key);
    activeMix.current.delete(key);
    if (gone?.music) swapCredit(key, gone.music.credit, null);
    setPhotos((ps) => {
      const g = ps.find((p) => p.key === key);
      revoke(g?.preview);
      revoke(g?.original?.preview);
      return ps.filter((p) => p.key !== key);
    });
  }

  // A CC BY track's credit goes at the end of the main wording and of every account's own wording. It is only
  // taken off when no other video in the post still uses that track.
  function swapCredit(key: string, oldCredit: string | null, newCredit: string | null) {
    if (oldCredit === newCredit) return;
    const keep = oldCredit !== null && photosNow.current.some((o) => o.key !== key && o.music?.credit === oldCredit);
    const gone = keep ? null : oldCredit;
    setCaption((c) => withCredit(c, gone, newCredit));
    setOverrides((o) => Object.fromEntries(Object.entries(o).map(([id, text]) => [id, withCredit(text, gone, newCredit)])));
    // Hand-edited thread parts don't follow the words, so the credit goes on (or comes off) their last part.
    setSplits((s) => Object.fromEntries(Object.entries(s).map(([id, st]) => [id, st.mode !== 'manual' || !st.parts ? st : {
      ...st, source: withCredit(st.source ?? '', gone, newCredit),
      parts: st.parts.map((p, i) => (i === st.parts!.length - 1 ? withCredit(p, gone, newCredit) : p)),
    }])));
  }

  async function applyMusic(key: string, r: MusicResult) {
    const p = photos.find((x) => x.key === key);
    if (!p?.assetId) return;
    const original = p.original ?? { preview: p.preview, assetId: p.assetId };
    const music = { label: r.label, credit: r.credit, settings: r.settings };
    const mixId = crypto.randomUUID();
    activeMix.current.set(key, mixId);
    // Only touches the video while this mix is still the one it is waiting for.
    const update = (patch: Partial<Photo>) => setPhotos((ps) => ps.map((x) => (x.key === key && x.mixId === mixId ? { ...x, ...patch } : x)));
    if (p.original) revoke(p.preview); // the earlier mix; the original stays
    swapCredit(key, p.music?.credit ?? null, r.credit);
    const mixedUrl = URL.createObjectURL(r.blob);
    setPhotos((ps) => ps.map((x) => (x.key === key ? { ...x, preview: mixedUrl, assetId: undefined, error: undefined, original, music, mixId } : x)));
    setMusicFor(null);
    try {
      const file = new File([r.blob], 'video-with-music.mp4', { type: 'video/mp4' });
      const assetId = await uploadMedia(workspaceId, await prepareMedia(file));
      saveLink(assetId, { originalAssetId: original.assetId, ...music });
      if (activeMix.current.get(key) === mixId) activeMix.current.delete(key);
      update({ assetId, mixId: undefined });
    } catch (e) {
      // Never leave the post without its video: put the original back and say what happened. Skipped when the
      // owner already took this music off, removed the video or chose another track while it uploaded.
      if (activeMix.current.get(key) !== mixId) return;
      activeMix.current.delete(key);
      revoke(mixedUrl);
      swapCredit(key, r.credit, null);
      update({ preview: original.preview, assetId: original.assetId, original: undefined, music: undefined, mixId: undefined,
        error: `The video with music did not upload (${(e as Error).message}). The video without music is still attached.` });
    }
  }

  function removeMusic(key: string) {
    const p = photos.find((x) => x.key === key);
    if (!p?.original) return;
    activeMix.current.delete(key);
    revoke(p.preview);
    swapCredit(key, p.music?.credit ?? null, null);
    const back = p.original;
    setPhotos((ps) => ps.map((x) => (x.key === key ? { ...x, preview: back.preview, assetId: back.assetId, error: undefined, original: undefined, music: undefined, mixId: undefined } : x)));
  }
  const musicPhoto = musicFor ? photos.find((p) => p.key === musicFor) : undefined;
  const movePhoto = (i: number, by: number) => setPhotos((ps) => {
    const j = i + by;
    if (j < 0 || j >= ps.length) return ps;
    const next = [...ps];
    [next[i], next[j]] = [next[j]!, next[i]!];
    return next;
  });
  function addFromLibrary() {
    const have = new Set(photos.map((p) => p.assetId));
    const add = library.filter((l) => choosing.has(l.id) && !have.has(l.id)).slice(0, MAX_PHOTOS - photos.length);
    // A fresh key: after a mix the same library item can be picked again while the mixed copy is still attached.
    setPhotos((ps) => [...ps, ...add.map((l) => ({ key: crypto.randomUUID(), preview: l.url, alt: l.alt ?? '', assetId: l.id, video: l.video }))]);
    setChoosing(new Set());
    dialog.current?.close();
  }

  const set = (v: { date: string; time: string }) => { setDate(v.date); setTime(v.time); };
  const scheduleLabel = pending ? 'Saving…' : rewording ? 'Rewording…' : needsApproval ? 'Send for approval' : edit?.hasTime ? 'Save changes' : 'Schedule';
  const autoCount = chosen.filter((a) => a.auto).length;

  return (
    <form action={action} onSubmit={checkCuts} className="grid-2">
      <div className="stack" style={{ gap: 16 }}>
        <div ref={errorBox} tabIndex={-1} role="alert" style={{ outline: 'none' }}>
          {state.errors.length > 0 && (
            <div className="notice bad"><ul className="alerts-list">{state.errors.map((e) => <li key={e}>{e}</li>)}</ul></div>
          )}
        </div>

        <section className="card">
          <h2>Where it goes</h2>
          <div className="pick" role="group" aria-label="Accounts to post to">
            {accounts.map((a) => (
              <label key={a.id}>
                <input
                  type="checkbox" name="account" value={a.id} checked={picked.has(a.id)}
                  onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(a.id); else n.delete(a.id); return n; })}
                />
                <Pf platform={a.platform} />
                <span>{platformLabel(a.platform)} <span className="muted">{handleText(a.platform, a.handle)}</span></span>
              </label>
            ))}
          </div>
          {chosen.length > 0 && (
            <p className="muted">
              {autoCount === chosen.length ? 'This goes out automatically at its time.'
                : autoCount === 0 ? 'You post these by hand: we remind you at the time, with the words ready.'
                : `Own Your Post publishes ${autoCount} of these by itself. For the rest it reminds you at the time, with the words ready.`}
            </p>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2><label htmlFor="caption" style={{ fontSize: 'inherit' }}>What it says</label></h2>
            {chosen.length > 1 && activeAccount && matchable.includes(activeAccount) && (
              <button type="button" className="secondary sm" onClick={() => matchOthers([activeAccount])} disabled={rewording}><Icon name="undo" size={15} /> {rewording ? 'Working…' : 'Match the others'}</button>
            )}
          </div>
          {chosen.length > 1 && (
            <div className="tabs" role="tablist" aria-label="Wording for each account">
              <button type="button" role="tab" aria-selected={tab === 'all'} onClick={() => setTab('all')}>Every account</button>
              {chosen.map((a) => (
                <button key={a.id} type="button" role="tab" aria-selected={tab === a.id} onClick={() => setTab(a.id)}>
                  <Pf platform={a.platform} /> {platformLabel(a.platform)}{different.includes(a) ? ' •' : ''}
                </button>
              ))}
            </div>
          )}
          {chosen.length > 1 && !activeAccount && different.length > 0 && (
            <div className="notice stack" role="group" aria-label="Accounts with their own wording">
              {different.map((a) => (
                <div key={a.id} className="row" style={{ gap: 8 }}>
                  <Pf platform={a.platform} />
                  <span>{platformLabel(a.platform)} <span className="muted">{handleText(a.platform, a.handle)}</span> says something different.</span>
                  {matchable.includes(a) && <button type="button" className="secondary sm" onClick={() => matchOthers([a])} disabled={rewording}>{rewording ? 'Working…' : 'Match the others'}</button>}
                </div>
              ))}
              {matchable.length > 1 && <div className="row"><button type="button" className="ghost sm" onClick={() => matchOthers(matchable)} disabled={rewording}>Match all {matchable.length}</button></div>}
            </div>
          )}
          {chosen.length > 1 && activeAccount && compare(activeAccount).state === 'no_link' && (
            <p className="muted small">Same words as the others, with the link left out: {platformLabel(activeAccount.platform)} charges more for a post with a link.</p>
          )}
          {rewordNote && <p className="notice" role="status">{rewordNote}</p>}
          <textarea
            ref={textBox} id="caption" rows={7} value={editing} onChange={(e) => setText(e.target.value)} aria-describedby="caption-count"
            placeholder={activeAccount ? `Wording just for ${platformLabel(activeAccount.platform)}` : 'Write the post'}
          />
          <div className="row" style={{ gap: 6 }}>
            {people.length > 0 ? (
              <>
                <label htmlFor="tag-person" className="muted small">Tag someone</label>
                <select id="tag-person" value={tagPick} onChange={(e) => { if (e.target.value) insertTag(e.target.value); setTagPick(''); }}>
                  <option value="">Pick a person…</option>
                  {people.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                </select>
                <a className="muted small" href={`/w/${workspaceId}/people`}>People</a>
              </>
            ) : (
              <span className="muted small">To tag someone with their own handle on each platform, add them on the <a href={`/w/${workspaceId}/people`}>People</a> page.</span>
            )}
          </div>
          {unknownTags.length > 0 && (
            <p className="notice warn small">Not on your People list yet, so {unknownTags.length > 1 ? 'they go out as plain names' : 'it goes out as a plain name'}: {unknownTags.map((n) => `@[${n}]`).join(', ')}. Add them on the <a href={`/w/${workspaceId}/people`}>People</a> page to tag them.</p>
          )}
          <input type="hidden" name="caption" value={caption} />
          {submissionKey && <input type="hidden" name="submission" value={submissionKey} />}
          {chosen.map((a) => overrides[a.id] !== undefined && overrides[a.id] !== caption && (
            <input key={a.id} type="hidden" name={`caption_${a.id}`} value={overrides[a.id]} />
          ))}
          {chosen.map((a) => {
            const parts = splitOf(a).parts;
            return parts && <input key={a.id} type="hidden" name={`thread_${a.id}`} value={JSON.stringify(parts)} />;
          })}
          <p id="caption-count" className="counter" aria-live="polite">
            {chosen.length === 0 ? 'Pick an account to see its character limit.' : chosen.filter((a) => a.max !== null && a.unit).map((a) => {
              const n = measureLength(wordsFor(a), a.unit!);
              const parts = splitOf(a).parts;
              if (parts) return <span key={a.id}><Pf platform={a.platform} /> {parts.length} posts</span>;
              return <span key={a.id} className={n > a.max! ? 'over' : undefined}><Pf platform={a.platform} /> {fmt(n)}/{fmt(a.max!)}{n > a.max! ? ` · ${fmt(n - a.max!)} over` : ''}</span>;
            })}
          </p>
          {chosen.map((a) => {
            const rule = ruleOf(a);
            if (!rule) return null;
            const text = textFor(a.id);
            const st = splits[a.id] ?? AUTO;
            const { parts, manual, stale } = splitOf(a);
            const tooLong = !fits(wordsFor(a, text), rule);
            const name = `${platformLabel(a.platform)} @${a.handle}`;
            const linkReply = LINK_REPLY.has(a.platform) && a.threads && findUrls(text).length > 0 && text.trim().length > 0;
            const auto = () => setSplit(a.id, (s) => ({ ...AUTO, numbered: s.numbered, links: s.links }));
            if (!parts && !tooLong) {
              return linkReply ? (
                <div key={a.id} className="row" style={{ gap: 6 }}>
                  <button type="button" className="ghost sm" onClick={() => setSplit(a.id, (s) => ({ ...AUTO, numbered: s.numbered, links: true }))}>
                    Put the link in a reply on {name}
                  </button>
                </div>
              ) : null;
            }
            if (!parts) {
              const over = countFor(wordsFor(a, text), rule) - rule.max;
              return (
                <div key={a.id} className="notice warn stack" role="group" aria-label={`Too long for ${name}`}>
                  <span>{over > 0 ? `${fmt(over)} characters too long for ${name}, which takes ${fmt(rule.max)}.` : `Too long for ${name}.`}</span>
                  <div className="row" style={{ gap: 6 }}>
                    {a.threads && <button type="button" className="secondary sm" onClick={auto}>Split into a thread</button>}
                    {linkReply && (
                      <button type="button" className="ghost sm" onClick={() => setSplit(a.id, (s) => ({ ...AUTO, numbered: s.numbered, links: true }))}>Put the link in a reply</button>
                    )}
                    <button type="button" className="secondary sm" onClick={() => writeShorter(a)}>Write a shorter version</button>
                  </div>
                </div>
              );
            }
            return (
              <fieldset key={a.id} className="stack">
                <legend>
                  {tooLong ? `Too long for ${name}, so it’s split into ${parts.length} posts` : `${name}: the link goes in a reply`}, each a reply to the one before.
                </legend>
                {manual && (
                  <p className="muted small">
                    {stale ? 'You changed the full text after editing the parts. These parts are what goes out.' : 'You edited the parts, so they no longer follow the full text.'}
                    {' '}<button type="button" className="ghost sm" onClick={auto}>Split again from the full text</button>
                  </p>
                )}
                {parts.map((p, i) => {
                  const n = countFor(wordsFor(a, p), rule);
                  const id = `part-${a.id}-${i}`;
                  return (
                    <div key={i} className="stack" style={{ gap: 4 }}>
                      <label htmlFor={id}>Part {i + 1}</label>
                      <textarea id={id} rows={3} value={p} onChange={(e) => setSplit(a.id, (s) => editPart(s, parts, i, e.target.value, text))} aria-describedby={`${id}-n`} />
                      <span id={`${id}-n`} className={`muted small${fits(wordsFor(a, p), rule) && p.trim() ? '' : ' over'}`}>
                        {fmt(n)}/{fmt(rule.max)}{n > rule.max ? ` · ${fmt(n - rule.max)} over` : ''}{p.trim() ? '' : ' · empty'}
                      </span>
                    </div>
                  );
                })}
                <label className="check">
                  <input type="checkbox" checked={st.numbered} onChange={(e) => setSplit(a.id, (s) => setNumbered(s, e.target.checked))} />
                  Number the parts (1/{parts.length})
                </label>
                <div className="row" style={{ gap: 6 }}>
                  {linkReply && !st.links && !manual && (
                    <button type="button" className="ghost sm" onClick={() => setSplit(a.id, (s) => ({ ...s, links: true }))}>Put the link in a reply</button>
                  )}
                  <button type="button" className="ghost sm" onClick={() => setSplit(a.id, () => ({ ...AUTO, mode: 'off' }))}>Undo split</button>
                  <button type="button" className="ghost sm" onClick={() => writeShorter(a)}>Write a shorter version instead</button>
                </div>
              </fieldset>
            );
          })}
          {chosen.length > 1 && tab === 'all' && <p className="muted">Need different wording somewhere? Pick that account’s tab above.</p>}
        </section>

        {chosen.filter((a) => a.platform === 'pinterest' && a.auto).map((a) => {
          const pin = pinFor(a.id);
          const list = boards[a.id];
          // Keep a board picked earlier even when Pinterest's list could not be read this time.
          const options = list ?? (pin.boardId ? [{ id: pin.boardId, name: 'The board picked before' }] : []);
          return (
            <section key={a.id} className="card">
              <h2><Pf platform="pinterest" /> Pin for {handleText(a.platform, a.handle)}</h2>
              <p className="muted">The words above become the Pin’s description. One photo or one video makes one Pin.</p>
              <div className="row">
                <label style={{ flex: '1 1 200px' }}>
                  <span>Board</span>
                  <select name={`pin_board_${a.id}`} value={pin.boardId} onChange={(e) => setPin(a.id, { boardId: e.target.value })}>
                    <option value="">Pick a board</option>
                    {options.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </label>
                <label style={{ flex: '1 1 200px' }}>
                  <span>Title <span className="hint">(optional)</span></span>
                  <input name={`pin_title_${a.id}`} maxLength={100} value={pin.title} onChange={(e) => setPin(a.id, { title: e.target.value })} />
                </label>
              </div>
              <label>
                <span>Link <span className="hint">(optional, where the Pin leads)</span></span>
                <input name={`pin_link_${a.id}`} type="url" inputMode="url" maxLength={2048} placeholder="https://" value={pin.link} onChange={(e) => setPin(a.id, { link: e.target.value })} />
              </label>
              {!list && <p className="muted">Pinterest’s list of boards could not be read just now. Reload the page to try again.</p>}
              {list?.length === 0 && <p className="muted">This account has no boards yet. Make one in Pinterest, then reload this page.</p>}
            </section>
          );
        })}

        <section className="card">
          <div className="card-head">
            <h2>Photos and video</h2>
            <span className="muted">Optional · up to 4 photos for X and Bluesky, or one video</span>
          </div>
          {photos.length > 0 && (
            <ul className="shots">
              {photos.map((p, i) => (
                <li key={p.key} className="shot">
                  <MediaView src={p.preview} video={p.video} alt={p.alt || `${p.video ? 'Video' : 'Photo'} ${i + 1}`} className={p.assetId ? undefined : 'busy'} />
                  <div className="body">
                    {p.error ? <span className="notice bad small">{p.error}</span> : !p.assetId && <span className="muted" aria-live="polite">Uploading…</span>}
                    {p.assetId && (
                      <>
                        <input type="hidden" name="media" value={p.assetId} />
                        <textarea
                          name={`alt_${p.assetId}`} rows={2} maxLength={1000} value={p.alt} placeholder="Describe it for people who can’t see it"
                          aria-label={`Description of photo ${i + 1}`}
                          onChange={(e) => setPhotos((ps) => ps.map((x) => (x.key === p.key ? { ...x, alt: e.target.value } : x)))}
                        />
                      </>
                    )}
                    {p.video && p.music && <span className="muted small"><Icon name="music" size={14} /> {p.music.label}</span>}
                    {p.video && p.music && !p.original && p.assetId && (
                      <span className="muted small">To change this music, add the video without music again.</span>
                    )}
                    {p.video && (p.assetId || p.original) && (!p.music || p.original) && (
                      <div className="row" style={{ gap: 6 }}>
                        <button type="button" className="secondary sm" onClick={() => setMusicFor(p.key)} disabled={!p.assetId}>
                          <Icon name="music" size={15} /> {p.music ? 'Change music' : 'Add music'}
                        </button>
                        {p.music && <button type="button" className="ghost sm" onClick={() => removeMusic(p.key)}>Take the music off</button>}
                      </div>
                    )}
                    <div className="tools">
                      <span className="row" style={{ gap: 4, flexWrap: 'nowrap' }}>
                        <button type="button" className="secondary sm icon" onClick={() => movePhoto(i, -1)} disabled={i === 0} aria-label={`Move photo ${i + 1} earlier`}><Icon name="left" size={15} /></button>
                        <button type="button" className="secondary sm icon" onClick={() => movePhoto(i, 1)} disabled={i === photos.length - 1} aria-label={`Move photo ${i + 1} later`}><Icon name="right" size={15} /></button>
                      </span>
                      <button type="button" className="ghost sm icon" onClick={() => removePhoto(p.key)} aria-label={`Remove photo ${i + 1}`} title="Remove this photo"><Icon name="trash" size={15} /></button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {photos.length < MAX_PHOTOS && (
            <div
              className={`dropzone${dragging ? ' over' : ''}`}
              onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => { e.preventDefault(); setDragging(false); void addFiles([...e.dataTransfer.files]); }}
            >
              <Icon name="upload" size={22} />
              <span>Drop photos or a video here, or</span>
              <div className="row" style={{ justifyContent: 'center' }}>
                <label className="button secondary sm" style={{ flexDirection: 'row' }}>
                  Choose from this device
                  <input
                    type="file" multiple accept={MEDIA_ACCEPT}
                    onChange={(e) => { const files = [...(e.currentTarget.files ?? [])]; if (files.length) void addFiles(files); e.currentTarget.value = ''; }}
                  />
                </label>
                {library.length > 0 && (
                  <button type="button" className="secondary sm" onClick={() => dialog.current?.showModal()}><Icon name="image" size={15} /> Pick from the library</button>
                )}
              </div>
            </div>
          )}
          {ready.length > 0 && childConsent && (
            <label className="check">
              <input type="checkbox" name="child_ok" required />
              {ready.some((p) => p.video)
                ? 'No child appears or is heard in this video, or a parent has said yes'
                : ready.length === 1 ? 'No child appears in this photo, or a parent has said yes' : 'No child appears in these photos, or a parent has said yes'}
            </label>
          )}
          {uploading && <p className="muted" role="status">Waiting for the upload to finish.</p>}
        </section>

        {photos.some((p) => p.video) && chosen.some((a) => a.platform === 'instagram' && a.auto) && (
          <section className="card">
            <h2><Pf platform="instagram" /> Trial reel</h2>
            <p className="muted">A trial reel is shown to people who don’t follow you first, so you can test it before your followers see it. Reels only, on accounts with enough followers.</p>
            <label>
              <span>Who sees it first on Instagram</span>
              <select name="trial_reel" value={trial} onChange={(e) => setTrial(e.target.value)}>
                <option value="">Normal reel: followers and everyone</option>
                <option value="manual">Trial reel: I share it with followers myself in Instagram</option>
                <option value="auto">Trial reel: Instagram shares it with followers if it does well</option>
              </select>
            </label>
          </section>
        )}

        {replies && !edit && chosen.some((a) => a.platform === 'instagram') && (
          <RepliesPanel replies={replies} business={business} caption={caption}
            onInsertCaption={(line) => setCaption((c) => (c.includes(line) ? c : `${c.trimEnd()}${c.trim() ? '\n\n' : ''}${line}`))} />
        )}

        {followUp && <FollowUpPanel initial={followUp.initial} accounts={chosen} />}

        <section className="card">
          <h2>When</h2>
          <div className="row">
            <label>Date<input type="date" name="date" min={edit ? undefined : today} value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <label>Time<input type="time" name="time" step={60} value={time} onChange={(e) => setTime(e.target.value)} /></label>
            <label style={{ flex: '1 1 160px' }}>
              <span>Label <span className="hint">(optional)</span></span>
              <input name="label" list="labels" maxLength={40} defaultValue={initial?.label ?? ''} placeholder="Campaign or theme" autoComplete="off" />
              <datalist id="labels">{labels.map((l) => <option key={l} value={l} />)}</datalist>
            </label>
          </div>
          <div className="quick" role="group" aria-label="Quick times">
            <button type="button" onClick={() => set(clock(timezone, 2))}>Now</button>
            <button type="button" onClick={() => set(clock(timezone, 60))}>In 1 hour</button>
            <button type="button" onClick={() => set({ date: plusDays(clock(timezone, 0).date, 1), time: '09:00' })}>Tomorrow 9:00 AM</button>
            <button type="button" onClick={() => set({ date: plusDays(clock(timezone, 0).date, 1), time: '12:00' })}>Tomorrow noon</button>
            <button type="button" onClick={() => set({ date: plusDays(clock(timezone, 0).date, 1), time: '19:00' })}>Tomorrow 7:00 PM</button>
          </div>
          {!edit && <RepeatFields firstDate={date || null} needsApproval={needsApproval} />}
          <p className="muted">
            Times are in {timezone.replace(/_/g, ' ')}.
            {needsApproval ? ' Your posts wait for approval before they are scheduled.' : ''}
            {!needsApproval && edit?.waiting ? ' This post is waiting for approval. Saving keeps it waiting; approve it from its page when it is ready.' : ''}
          </p>
          <div className="row">
            <button type="submit" name="intent" value="schedule" disabled={pending || uploading || rewording}>{scheduleLabel}</button>
            <button type="submit" name="intent" value="draft" className="secondary" disabled={pending || uploading || rewording}>
              {edit?.hasTime ? 'Move to drafts' : 'Save as a draft'}
            </button>
          </div>
        </section>
      </div>

      <aside className="stack sticky" aria-label="Preview">
        <div className="card-head"><h2>Preview</h2><span className="muted">A sketch; each app adds its own look</span></div>
        {chosen.length === 0 && <div className="card flat"><div className="empty"><span>Pick an account to see how the post reads there.</span></div></div>}
        {chosen.map((a) => {
          const parts = splitOf(a).parts;
          const text = wordsFor(a, parts ? parts.join('\n\n— reply —\n\n') : textFor(a.id));
          const cells = graphemes(text);
          const over = !parts && a.max !== null && a.unit === 'graphemes' && cells.length > a.max;
          const shown = ready.slice(0, 4);
          return (
            <div key={a.id} className="preview" style={{ ['--biz' as string]: color }}>
              <div className="preview-head">
                <span className="avatar" aria-hidden="true">{business.slice(0, 1).toUpperCase()}</span>
                <span className="clip"><strong>{business}</strong><br /><span className="muted">{handleText(a.platform, a.handle)}</span></span>
                <span style={{ marginLeft: 'auto' }}><Pf platform={a.platform} large /></span>
              </div>
              {text.trim()
                ? <p className="caption">{over ? <>{cells.slice(0, a.max!).join('')}<span className="cut">{cells.slice(a.max!).join('')}</span></> : text}</p>
                : <p className="muted">Nothing written yet.</p>}
              {shown.length > 0 && (
                <div className={`preview-photos${shown.length === 1 ? ' one' : ''}`}>
                  {shown.map((p) => <MediaView key={p.key} src={p.preview} video={p.video} alt={p.alt} controls={p.video} />)}
                </div>
              )}
              <span className="muted">
                {a.auto ? 'Posted by Own Your Post' : 'Posted by you'}
                {ready.length > 4 ? ` · ${ready.length} photos` : ''}
                {compare(a).state === 'own' ? ' · its own wording' : compare(a).state === 'no_link' ? ' · same words, link left out' : ''}
              </span>
            </div>
          );
        })}
      </aside>

      {musicPhoto && (
        <MusicDialog
          key={musicPhoto.key}
          workspaceId={workspaceId}
          videoUrl={musicPhoto.original?.preview ?? musicPhoto.preview}
          open
          onClose={() => setMusicFor(null)}
          onApply={(r) => void applyMusic(musicPhoto.key, r)}
          current={musicPhoto.music ? { label: musicPhoto.music.label, settings: musicPhoto.music.settings } : null}
        />
      )}

      <dialog ref={dialog} aria-labelledby="lib-title" onClose={() => setChoosing(new Set())}>
        <div className="dialog-body">
          <div className="card-head">
            <h2 id="lib-title">Pick from the library</h2>
            <button type="button" className="ghost sm icon" onClick={() => dialog.current?.close()} aria-label="Close"><Icon name="x" /></button>
          </div>
          <ul className="lib-pick">
            {library.map((l) => {
              const used = photos.some((p) => p.assetId === l.id);
              return (
                <li key={l.id}>
                  <button
                    type="button" disabled={used} aria-pressed={choosing.has(l.id)} title={l.alt ?? undefined}
                    onClick={() => setChoosing((s) => { const n = new Set(s); if (n.has(l.id)) n.delete(l.id); else n.add(l.id); return n; })}
                  >
                    <MediaView src={l.url} video={l.video} name={l.name} alt={l.alt ?? ((l.video && l.name) || `${l.video ? 'Video' : 'Photo'} without a description`)} />
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="secondary" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="button" onClick={addFromLibrary} disabled={choosing.size === 0}>
              {choosing.size === 0 ? 'Add photos' : choosing.size === 1 ? 'Add 1 photo' : `Add ${choosing.size} photos`}
            </button>
          </div>
        </div>
      </dialog>
    </form>
  );
}
