'use client';

import { useMemo, useState, useTransition } from 'react';
import { blankCount, layoutText, type Aspect, type TextStyle } from '@sentstamp/slideshow';
import { saveSlides, searchSlidePhotos, setSlidePicture, type PhotoHit, type SlideEdit } from '../actions';
import type { ImagePolicy, PictureSource } from '@sentstamp/slideshow';

export interface EditorSlide {
  id: string;
  role: string;
  text: string;
  style: TextStyle;
  color: string;
  align: 'left' | 'center';
  y: number;
  darken: number;
  plateFrom: string;
  plateTo: string;
  imageUrl: string | null;
  credit: string | null;
}

export function SlideEditor({
  workspaceId, slideshowId, initialAspect, initialRevision, initialCaption, initialTags, slides: initial, locked,
  imagePolicy, library, canSearch, canGenerate,
}: {
  workspaceId: string;
  slideshowId: string;
  initialAspect: Aspect;
  initialRevision: number;
  initialCaption: string;
  initialTags: string;
  slides: EditorSlide[];
  locked: boolean;
  imagePolicy: ImagePolicy;
  library: { id: string; url: string; alt: string }[];
  canSearch: boolean;
  canGenerate: boolean;
}) {
  const [slides, setSlides] = useState(initial);
  // The version this editor shows; saves refuse if someone else changed the slideshow since.
  const [revision, setRevision] = useState(initialRevision);
  const [index, setIndex] = useState(0);
  const [aspect, setAspect] = useState<Aspect>(initialAspect);
  const [caption, setCaption] = useState(initialCaption);
  const [tags, setTags] = useState(initialTags);
  const [message, setMessage] = useState('');
  const [pending, start] = useTransition();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<PhotoHit[]>([]);
  const slide = slides[index] ?? slides[0];
  // What is on screen, minus pictures (those save the moment they are picked). Schedule refuses while it
  // differs from what was last saved, so an approval is always for the saved version.
  const contentOf = (cap: string, tg: string) => JSON.stringify([aspect, cap, tg, slides.map((s) => [s.id, s.text, s.style, s.color, s.align, s.y, s.darken])]);
  const content = contentOf(caption, tags);
  const [savedContent, setSavedContent] = useState(content);
  const unsaved = content !== savedContent;
  const blanks = blankCount(slides.map((s) => ({ text: s.text, hasPicture: !!s.imageUrl })), caption);

  const laid = useMemo(() => (slide ? layoutText(slide.text, slide.y) : null), [slide]);

  function patch(partial: Partial<EditorSlide>) {
    setSlides((all) => all.map((s, i) => (i === index ? { ...s, ...partial } : s)));
  }
  function move(dir: -1 | 1) {
    setSlides((all) => {
      const next = [...all];
      const j = index + dir;
      if (j < 0 || j >= next.length) return all;
      const a = next[index]!;
      const b = next[j]!;
      next[index] = b;
      next[j] = a;
      return next;
    });
    setIndex((i) => Math.min(slides.length - 1, Math.max(0, i + dir)));
  }

  function applyPicture(source: PictureSource, extra: { assetId?: string; remoteUrl?: string; credit?: string; width?: number; height?: number } = {}, file?: File) {
    start(async () => {
      const forSlide = slide!.id;
      const res = await setSlidePicture(workspaceId, slideshowId, forSlide, { source, text: slide!.text, ...extra, revision }, file);
      setMessage(res.errors[0] ?? 'Picture saved.');
      if (!res.errors.length) {
        setSlides((all) => all.map((s) => (s.id === forSlide ? { ...s, imageUrl: res.imageUrl, credit: res.credit } : s)));
        if (typeof res.revision === 'number') setRevision(res.revision);
      }
    });
  }

  function save() {
    const payload = {
      aspect,
      revision,
      caption,
      hashtags: tags,
      slides: slides.map((s): SlideEdit => ({
        id: s.id, text: s.text, style: s.style, color: s.color, align: s.align, y: s.y, darken: s.darken,
      })),
    };
    start(async () => {
      const res = await saveSlides(workspaceId, slideshowId, payload);
      setMessage(res.errors[0] ?? 'Saved.');
      if (!res.errors.length) {
        // Show what the server kept, and count that as saved; anything it dropped is no longer on screen.
        // A field typed into while the save was on its way keeps the newer text (and so shows as unsaved).
        const kept = res.saved ?? { caption, hashtags: tags };
        setCaption((now) => (now === caption ? kept.caption : now));
        setTags((now) => (now === tags ? kept.hashtags : now));
        setSavedContent(contentOf(kept.caption, kept.hashtags));
        if (typeof res.revision === 'number') setRevision(res.revision);
      }
    });
  }

  if (!slide || !laid) return null;
  const fontCqw = laid.fontSize / 10.8;

  return (
    <div className="studio">
      <input type="hidden" name="revision" form="slideshow-schedule" value={unsaved ? 'unsaved' : String(revision)} />
      {blanks > 0 && !locked && <p className="notice warn" role="status">{blanks === 1 ? '1 blank is left' : `${blanks} blanks are left`}. It can’t be scheduled until you fill {blanks === 1 ? 'it' : 'them'} in.</p>}
      {unsaved && !locked && <p className="notice warn" role="status">You have changes that are not saved. Save them before you schedule.</p>}
      <div className="studio-stage">
        <div className="studio-phone">
          <div className={`studio-screen ${aspect === '4:5' ? 'a45' : ''}`} style={{ background: `linear-gradient(145deg, ${slide.plateFrom}, ${slide.plateTo})` }}>
            {slide.imageUrl && <img src={slide.imageUrl} alt="" />}
            <div className="studio-shade" style={{ opacity: slide.darken / 100 }} />
            <p
              className={`studio-type ${slide.style}`}
              style={{
                top: `${laid.y}%`,
                textAlign: slide.align,
                color: slide.color,
                fontSize: `${fontCqw}cqw`,
                ['--stroke' as string]: `${Math.max(0.045, 6 / laid.fontSize)}em`,
              }}
            >{laid.lines.join('\n')}</p>
            {slide.credit && <span className="studio-credit">{slide.credit}</span>}
          </div>
        </div>
        <div className="film" role="list">
          {slides.map((s, i) => (
            <button key={s.id} type="button" className={i === index ? 'on' : ''} aria-current={i === index ? 'true' : undefined} onClick={() => setIndex(i)}>
              <span style={{ background: `linear-gradient(145deg, ${s.plateFrom}, ${s.plateTo})` }} />
              {i + 1}
            </button>
          ))}
        </div>
      </div>

      <div className="card studio-controls">
        <div className="row spread">
          <h2>Slide {index + 1} <span className="muted">{slide.role}</span></h2>
          <div className="row">
            <button type="button" className="secondary sm" onClick={() => move(-1)} disabled={locked || index === 0}>Up</button>
            <button type="button" className="secondary sm" onClick={() => move(1)} disabled={locked || index === slides.length - 1}>Down</button>
          </div>
        </div>
        <label>Words
          <textarea rows={4} maxLength={280} value={slide.text} disabled={locked} onChange={(e) => patch({ text: e.target.value })} />
        </label>
        <div className="row">
          <label>Type
            <select value={slide.style} disabled={locked} onChange={(e) => patch({ style: e.target.value as TextStyle })}>
              <option value="outline">Outline</option>
              <option value="shadow">Shadow</option>
              <option value="plain">Plain</option>
            </select>
          </label>
          <label>Color<input type="color" value={slide.color} disabled={locked} onChange={(e) => patch({ color: e.target.value })} /></label>
          <label>Align
            <select value={slide.align} disabled={locked} onChange={(e) => patch({ align: e.target.value as 'left' | 'center' })}>
              <option value="center">Center</option>
              <option value="left">Left</option>
            </select>
          </label>
        </div>
        <label>Position, {slide.y}%
          <input type="range" min={8} max={78} value={slide.y} disabled={locked} onChange={(e) => patch({ y: Number(e.target.value) })} />
        </label>
        <label>Darken the picture, {slide.darken}%
          <input type="range" min={0} max={70} value={slide.darken} disabled={locked} onChange={(e) => patch({ darken: Number(e.target.value) })} />
        </label>
        <div className="stack">
          <h3>Picture</h3>
          <p className="muted">
            {imagePolicy === 'real_photos' && 'Real photos only. Upload one, pick one from the library, or search.'}
            {imagePolicy === 'illustrated' && 'Drawings for this brand. Upload one, or draw a new picture. Stock photos stay off.'}
            {imagePolicy === 'generated_ok' && 'Uploads, stock, or a generated picture.'}
          </p>
          <div className="row">
            <button type="button" className="secondary sm" disabled={locked || pending} onClick={() => applyPicture('plate')}>Color plate</button>
            {canGenerate && <button type="button" className="secondary sm" disabled={locked || pending} onClick={() => applyPicture('generated')}>Draw a picture</button>}
          </div>
          <label>Upload a JPEG or PNG
            <input type="file" accept="image/jpeg,image/png" disabled={locked || pending} onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) applyPicture('upload', {}, file);
              e.target.value = '';
            }} />
          </label>
          {library.length > 0 && (
            <div className="film" role="list">
              {library.map((p) => (
                <button key={p.id} type="button" disabled={locked || pending} onClick={() => applyPicture('upload', { assetId: p.id })} title={p.alt}>
                  <span style={{ backgroundImage: `url(${p.url})`, backgroundSize: 'cover' }} />
                  Lib
                </button>
              ))}
            </div>
          )}
          {canSearch && (
            <div className="row">
              <label className="grow">Search photos
                <input value={query} disabled={locked || pending} onChange={(e) => setQuery(e.target.value)} />
              </label>
              <button type="button" className="secondary" disabled={locked || pending} onClick={() => {
                start(async () => {
                  const res = await searchSlidePhotos(workspaceId, query);
                  setHits(res.photos);
                  if (res.error) setMessage(res.error);
                });
              }}>Search</button>
            </div>
          )}
          {hits.length > 0 && (
            <div className="film" role="list">
              {hits.map((h) => (
                <button key={h.url} type="button" disabled={locked || pending} onClick={() => applyPicture(h.source, { remoteUrl: h.url, credit: h.credit, width: h.width, height: h.height })} title={h.credit}>
                  <span style={{ backgroundImage: `url(${h.thumbUrl})`, backgroundSize: 'cover' }} />
                  Use
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="seg" role="group" aria-label="Shape">
          <button type="button" aria-pressed={aspect === '9:16'} onClick={() => setAspect('9:16')} disabled={locked}>9:16</button>
          <button type="button" aria-pressed={aspect === '4:5'} onClick={() => setAspect('4:5')} disabled={locked}>4:5</button>
        </div>
        <label>Caption<textarea rows={4} maxLength={4000} value={caption} disabled={locked} onChange={(e) => setCaption(e.target.value)} /></label>
        <label>Hashtags<input value={tags} disabled={locked} onChange={(e) => setTags(e.target.value)} /></label>
        {message && <p className={`notice ${message === 'Saved.' || message === 'Picture saved.' ? 'ok' : 'bad'}`} role="status">{message}</p>}
        {!locked && <button type="button" onClick={save} disabled={pending}>{pending ? 'Saving…' : 'Save'}</button>}
        {locked && <p className="muted">This slideshow is on the calendar, so it stays as it was scheduled. Make a copy to change it.</p>}
      </div>
    </div>
  );
}
