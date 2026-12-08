'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@/app/ui/icons';
import { decodeMusic, mixVideo, MixError } from '@/lib/audio-mix';
import { clock, creditLine, type MusicTrack } from '@/lib/music';

/** What the owner chose, handed back to the composer once the mixed video is ready. */
export interface MusicResult { blob: Blob; label: string; credit: string | null; settings: MusicSettings }
export interface MusicSettings { original: number; music: number; start: number }

interface Chosen { label: string; credit: string | null; buffer: AudioBuffer; url: string; trackId?: string }

const SUGGESTIONS = ['Upbeat', 'Happy', 'Calm', 'Acoustic guitar', 'Piano', 'Holiday'];
const DEFAULTS: MusicSettings = { original: 40, music: 80, start: 0 };

export function MusicDialog({ workspaceId, videoUrl, open, onClose, onApply, current }: {
  workspaceId: string;
  /** The video as it was before any music, so mixing again never stacks songs. */
  videoUrl: string;
  open: boolean;
  onClose: () => void;
  onApply: (r: MusicResult) => void;
  current: { label: string; settings: MusicSettings } | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const player = useRef<HTMLAudioElement>(null);
  const sample = useRef<HTMLAudioElement | null>(null);
  const lastSearch = useRef(0);
  const lastPick = useRef(0);
  const [tab, setTab] = useState<'find' | 'own'>('find');
  const [query, setQuery] = useState('');
  const [tracks, setTracks] = useState<MusicTrack[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [hearing, setHearing] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [owns, setOwns] = useState(false);
  const [settings, setSettings] = useState<MusicSettings>(current?.settings ?? DEFAULTS);
  const [previewing, setPreviewing] = useState(false);
  const [mixing, setMixing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => () => { if (chosen) URL.revokeObjectURL(chosen.url); }, [chosen]);

  function stopAll() {
    sample.current?.pause();
    setHearing(null);
    video.current?.pause();
    player.current?.pause();
    setPreviewing(false);
  }

  async function search(words: string) {
    setQuery(words);
    if (!words.trim()) return;
    const mine = ++lastSearch.current; // an older answer arriving late must not replace a newer one
    setSearching(true);
    setError(null);
    try {
      const res = await fetch(`/api/w/${workspaceId}/music?q=${encodeURIComponent(words)}`);
      const body = (await res.json().catch(() => ({}))) as { tracks?: MusicTrack[]; error?: string };
      if (mine !== lastSearch.current) return;
      if (!res.ok) throw new Error(body.error ?? 'The music search did not answer. Try again.');
      setTracks(body.tracks ?? []);
    } catch (e) {
      if (mine === lastSearch.current) setError((e as Error).message);
    } finally {
      if (mine === lastSearch.current) setSearching(false);
    }
  }

  function hear(t: MusicTrack) {
    if (hearing === t.id) { sample.current?.pause(); setHearing(null); return; }
    stopAll();
    sample.current ??= new Audio();
    sample.current.src = t.audioUrl;
    sample.current.onended = () => setHearing(null);
    void sample.current.play().then(() => setHearing(t.id), () => setError('That track would not play. Try another.'));
  }

  // Only the newest pick may land: a slow earlier track or file must not replace a later choice.
  async function use(bytes: ArrayBuffer, label: string, credit: string | null, mine: number, trackId?: string) {
    const buffer = await decodeMusic(bytes);
    if (mine !== lastPick.current) return;
    setChosen({ label, credit, buffer, trackId, url: URL.createObjectURL(new Blob([bytes])) });
    setSettings((s) => ({ ...s, start: 0 }));
  }

  async function pickTrack(t: MusicTrack) {
    stopAll();
    const mine = ++lastPick.current;
    setLoading(t.id);
    setError(null);
    try {
      const res = await fetch(t.audioUrl);
      if (!res.ok) throw new MixError('That track could not be downloaded. Try another.');
      await use(await res.arrayBuffer(), `${t.title} · ${t.creator}`, creditLine(t), mine, t.id);
    } catch (e) {
      if (mine === lastPick.current) setError((e as Error).message);
    } finally {
      if (mine === lastPick.current) setLoading(null);
    }
  }

  async function pickFile(file: File | undefined) {
    if (!file) return;
    stopAll();
    setError(null);
    if (file.size > 30 * 1024 * 1024) { setError('Audio files can be up to 30 MB.'); return; }
    const mine = ++lastPick.current;
    setLoading('own');
    try {
      await use(await file.arrayBuffer(), file.name.replace(/\.[^.]*$/, ''), null, mine);
    } catch (e) {
      if (mine === lastPick.current) setError((e as Error).message);
    } finally {
      if (mine === lastPick.current) setLoading(null);
    }
  }

  // Plays the video with the music at the chosen volumes. A close match of the mix, without the fade at the end.
  function preview() {
    const v = video.current;
    const a = player.current;
    if (!v) return;
    if (previewing) { stopAll(); return; }
    sample.current?.pause();
    setHearing(null);
    v.currentTime = 0;
    v.volume = settings.original / 100;
    v.muted = settings.original === 0;
    if (a && chosen) {
      a.currentTime = settings.start;
      a.volume = settings.music / 100;
      a.loop = true;
      void a.play();
    }
    void v.play();
    setPreviewing(true);
  }

  async function apply() {
    if (!chosen) return;
    stopAll();
    setMixing(true);
    setError(null);
    try {
      const source = await (await fetch(videoUrl)).blob();
      const blob = await mixVideo(source, chosen.buffer, {
        originalVolume: settings.original / 100, musicVolume: settings.music / 100, musicStartSec: settings.start,
      });
      onApply({ blob, label: chosen.label, credit: chosen.credit, settings });
    } catch (e) {
      if (!(e instanceof MixError)) console.error('Music mix failed', e); // The owner sees a plain message; this is for us
      setError(e instanceof MixError ? e.message : 'The music could not be added to this video. Try again, or try Chrome.');
    } finally {
      setMixing(false);
    }
  }

  const musicSec = chosen?.buffer.duration ?? 0;
  // The owner's own file needs their word that they may use it, whichever tab is open.
  const ownBlocked = chosen !== null && !chosen.trackId && !owns;

  return (
    <dialog
      ref={dialog} className="music-dialog" aria-labelledby="music-title"
      // Escape would close it mid-mix and the finished mix would then land on a closed dialog.
      onCancel={(e) => { if (mixing) e.preventDefault(); }}
      onClose={() => { stopAll(); onClose(); }}
    >
      <div className="dialog-body">
        <div className="card-head">
          <h2 id="music-title">Music and sound</h2>
          <button type="button" className="ghost sm icon" onClick={() => dialog.current?.close()} disabled={mixing} aria-label="Close"><Icon name="x" /></button>
        </div>
        <p className="muted">
          The music is mixed into the video itself, so it sounds the same on every platform. Instagram’s and TikTok’s own
          sounds can only be added inside their apps.
        </p>

        <div className="music-grid">
          <div className="stack" style={{ gap: 12 }}>
            <video ref={video} src={videoUrl} playsInline preload="metadata" className="music-video" onEnded={stopAll} />
            {chosen && <audio ref={player} src={chosen.url} preload="auto" />}
            <button type="button" className="secondary" onClick={preview}>
              <Icon name={previewing ? 'x' : 'play'} size={15} /> {previewing ? 'Stop' : chosen ? 'Play with the music' : 'Play'}
            </button>
          </div>

          <div className="stack" style={{ gap: 12 }}>
            <div className="tabs" role="tablist" aria-label="Where the music comes from">
              <button type="button" role="tab" aria-selected={tab === 'find'} onClick={() => setTab('find')}>Find music</button>
              <button type="button" role="tab" aria-selected={tab === 'own'} onClick={() => setTab('own')}>My own audio</button>
            </div>

            {tab === 'find' ? (
              <>
                {/* Not a form: this dialog sits inside the post's form, and Enter here must search, not save the post. */}
                <div className="row" role="search">
                  <input
                    type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Mood, style or instrument"
                    aria-label="Search for music" maxLength={80} style={{ flex: '1 1 160px' }}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void search(query); } }}
                  />
                  <button type="button" className="secondary" onClick={() => void search(query)} disabled={searching}>{searching ? 'Searching…' : 'Search'}</button>
                </div>
                <div className="quick" role="group" aria-label="Suggested searches">
                  {SUGGESTIONS.map((s) => <button key={s} type="button" onClick={() => void search(s)}>{s}</button>)}
                </div>
                {tracks && tracks.length === 0 && <p className="muted">Nothing found. Try other words.</p>}
                {tracks && tracks.length > 0 && (
                  <ul className="music-list">
                    {tracks.map((t) => (
                      <li key={t.id} className={chosen?.trackId === t.id ? 'on' : undefined}>
                        <button type="button" className="ghost sm icon" onClick={() => hear(t)} aria-label={`${hearing === t.id ? 'Stop' : 'Hear'} ${t.title}`}>
                          <Icon name={hearing === t.id ? 'x' : 'play'} size={15} />
                        </button>
                        <span className="clip">
                          <strong>{t.title}</strong><br />
                          <span className="muted">{t.creator} · {clock(t.durationMs)} · {t.license === 'cc0' ? 'free to use' : 'credit in caption'}</span>
                        </span>
                        <button type="button" className="secondary sm" onClick={() => void pickTrack(t)} disabled={loading !== null}>
                          {loading === t.id ? 'Loading…' : chosen?.trackId === t.id ? 'Chosen' : 'Use'}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="muted small">Music from Freesound through Openverse, under CC0 or CC BY licenses that allow business use.</p>
              </>
            ) : (
              <>
                <label className="button secondary" style={{ flexDirection: 'row' }} aria-disabled={loading !== null || mixing}>
                  {loading === 'own' ? 'Opening…' : 'Choose an audio file'}
                  <input type="file" accept="audio/*,.mp3,.m4a,.wav,.aac" disabled={loading !== null || mixing} onChange={(e) => { void pickFile(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
                </label>
                <label className="check">
                  <input type="checkbox" checked={owns} onChange={(e) => setOwns(e.target.checked)} />
                  I made this audio or have a license to use it in posts
                </label>
              </>
            )}

            {chosen && (
              // Locked while mixing: the mix uses the values from when "Add" was pressed.
              <fieldset className="card flat stack" style={{ gap: 10, margin: 0, minWidth: 0 }} disabled={mixing}>
                <span><Icon name="music" size={15} /> <strong>{chosen.label}</strong> <span className="muted">({clock(musicSec * 1000)})</span></span>
                {chosen.credit && <span className="muted small">Adds to the end of the caption: {chosen.credit}</span>}
                <label>Video’s own sound: {settings.original}%
                  <input type="range" min={0} max={100} step={5} value={settings.original} onChange={(e) => setSettings((s) => ({ ...s, original: Number(e.target.value) }))} />
                </label>
                <label>Music: {settings.music}%
                  <input type="range" min={0} max={100} step={5} value={settings.music} onChange={(e) => setSettings((s) => ({ ...s, music: Number(e.target.value) }))} />
                </label>
                <label>Music starts at {clock(settings.start * 1000)}
                  <input
                    type="range" min={0} max={Math.max(0, Math.floor(musicSec - 1))} step={0.5} value={settings.start}
                    onChange={(e) => setSettings((s) => ({ ...s, start: Number(e.target.value) }))}
                  />
                </label>
              </fieldset>
            )}
          </div>
        </div>

        {error && <p className="notice bad small" role="alert">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="secondary" onClick={() => dialog.current?.close()} disabled={mixing}>Cancel</button>
          <button type="button" onClick={() => void apply()} disabled={!chosen || mixing || loading !== null || ownBlocked}>
            {mixing ? 'Adding the music…' : current ? 'Replace the music' : 'Add to the video'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
