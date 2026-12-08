'use client';

import { useRef } from 'react';
import { Icon } from '@/app/ui/icons';

/**
 * The calendar's search and filters. A plain GET form: choosing from a list applies it at once, and Enter
 * applies the search. It works without scripts too (the Apply button shows then).
 */
export function Filters({ action, view, day, platforms, labels, value }: {
  action: string; view: string; day: string;
  platforms: { key: string; label: string }[]; labels: string[];
  value: { platform: string; status: string; label: string; q: string };
}) {
  const form = useRef<HTMLFormElement>(null);
  const apply = () => form.current?.requestSubmit();
  return (
    <form ref={form} action={action} method="get" className="toolbar" role="search" aria-label="Filter the calendar">
      <input type="hidden" name="view" value={view} />
      <input type="hidden" name="d" value={day} />
      <span className="search">
        <Icon name="search" size={16} />
        <input type="search" name="q" defaultValue={value.q} placeholder="Search captions" aria-label="Search captions" maxLength={80} />
      </span>
      <select name="platform" defaultValue={value.platform} onChange={apply} aria-label="Platform">
        <option value="">All platforms</option>
        {platforms.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
      </select>
      <select name="status" defaultValue={value.status} onChange={apply} aria-label="Status">
        <option value="">Any status</option>
        <option value="scheduled">Scheduled</option>
        <option value="needs">Needs someone</option>
        <option value="posted">Posted</option>
        <option value="draft">Drafts</option>
      </select>
      {labels.length > 0 && (
        <select name="label" defaultValue={value.label} onChange={apply} aria-label="Label">
          <option value="">All labels</option>
          {labels.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      )}
      <noscript><button type="submit" className="secondary sm">Apply</button></noscript>
    </form>
  );
}
