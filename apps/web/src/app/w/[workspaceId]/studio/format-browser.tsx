'use client';

import Link from 'next/link';
import { useMemo, useState } from 'react';

export interface FormatCard { id: string; name: string; niche: string; kind: string; summary: string; slides: number }
export interface NicheOption { id: string; label: string }

export function FormatBrowser({ workspaceId, formats, niches, writable }: {
  workspaceId: string; formats: FormatCard[]; niches: NicheOption[]; writable: boolean;
}) {
  const [q, setQ] = useState('');
  const [niche, setNiche] = useState('all');
  const [goal, setGoal] = useState('all');
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return formats.filter((f) => {
      if (niche !== 'all' && f.niche !== niche) return false;
      if (goal !== 'all' && !f.summary.toLowerCase().includes(`goal: ${goal}`)) return false;
      if (!needle) return true;
      return `${f.name} ${f.summary} ${f.kind} ${f.niche}`.toLowerCase().includes(needle);
    });
  }, [formats, q, niche, goal]);
  const page = shown.slice(0, 48);
  return (
    <section className="stack">
      <div className="toolbar">
        <label className="grow">Search
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="bedtime, bakery, teach…" />
        </label>
        <label>Niche
          <select value={niche} onChange={(e) => setNiche(e.target.value)}>
            <option value="all">All niches</option>
            {niches.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}
          </select>
        </label>
        <label>Goal
          <select value={goal} onChange={(e) => setGoal(e.target.value)}>
            <option value="all">Any goal</option>
            {['teach', 'awareness', 'convert', 'community'].map((g) => <option key={g} value={g}>{g}</option>)}
          </select>
        </label>
      </div>
      <p className="muted">{shown.length} formats{shown.length > page.length ? `, showing ${page.length}` : ''}.</p>
      <ul className="format-grid">
        {page.map((f) => (
          <li key={f.id} className="format-card">
            <span className="chip grey">{f.kind} · {f.slides}</span>
            <strong>{f.name}</strong>
            <p className="muted">{f.summary}</p>
            {writable && <Link href={`/w/${workspaceId}/studio/new?format=${f.id}`}>Write this</Link>}
          </li>
        ))}
      </ul>
    </section>
  );
}
