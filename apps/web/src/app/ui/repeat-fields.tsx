'use client';

import { useId, useState } from 'react';
import { MAX_COUNT, MAX_DAYS_APART, REPEAT_CHOICES, addMonths, choiceOf, dayLabel, nextDates, type RepeatChoice, type RepeatRule } from '@/lib/repeat';

// The repeat fields: how often, and when it ends. Sends repeat, repeat_every, repeat_end, repeat_until and
// repeat_count, which lib/repeat.ts reads on the server. `firstDate` is the first post's day (YYYY-MM-DD) or
// null for a post with no time; the next few days are shown from it.
export function RepeatFields({ firstDate, initial, allowNone = true, needsApproval }: {
  firstDate: string | null; initial?: RepeatRule | null; allowNone?: boolean; needsApproval: boolean;
}) {
  const id = useId();
  const [choice, setChoice] = useState<RepeatChoice>(initial ? choiceOf(initial) : allowNone ? 'none' : 'weekly');
  const [every, setEvery] = useState(String(initial && initial.frequency === 'daily' && initial.every > 1 ? initial.every : 3));
  const [end, setEnd] = useState<'count' | 'until'>(initial?.until ? 'until' : 'count');
  const [count, setCount] = useState(String(initial?.count ?? 4));
  const [until, setUntil] = useState(initial?.until ?? (firstDate ? addMonths(firstDate, 1) : ''));

  const rule: RepeatRule | null = choice === 'none' ? null : {
    frequency: choice === 'days' ? 'daily' : choice,
    every: choice === 'days' ? Math.max(1, Number(every) || 1) : 1,
    until: end === 'until' && until ? until : null,
    count: end === 'count' ? Number(count) || 0 : null,
  };
  const days = rule && firstDate && (rule.until || (rule.count ?? 0) >= 2) ? nextDates(firstDate, rule, 3) : [];
  const choices = allowNone ? REPEAT_CHOICES : REPEAT_CHOICES.filter((c) => c.value !== 'none');

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label>
          Repeat
          <select name="repeat" value={choice} onChange={(e) => setChoice(e.target.value as RepeatChoice)}>
            {choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        {choice === 'days' && (
          <label>
            Days apart
            <input name="repeat_every" type="number" inputMode="numeric" min={2} max={MAX_DAYS_APART} step={1} value={every}
              onChange={(e) => setEvery(e.target.value)} required style={{ width: 96 }} />
          </label>
        )}
      </div>
      {choice !== 'none' && (
        <fieldset className="stack" style={{ gap: 8 }}>
          <legend>It ends</legend>
          <div className="row" style={{ alignItems: 'center' }}>
            <label className="check">
              <input type="radio" name="repeat_end" value="count" checked={end === 'count'} onChange={() => setEnd('count')} />
              After
            </label>
            <input name="repeat_count" type="number" inputMode="numeric" min={2} max={MAX_COUNT} step={1} value={count}
              onChange={(e) => setCount(e.target.value)} disabled={end !== 'count'} aria-label="Posts in all, this one included" style={{ width: 84 }} />
            <span>posts in all, this one included</span>
          </div>
          <div className="row" style={{ alignItems: 'center' }}>
            <label className="check">
              <input type="radio" name="repeat_end" value="until" checked={end === 'until'} onChange={() => setEnd('until')} />
              On
            </label>
            <input name="repeat_until" type="date" value={until} min={firstDate ?? undefined} onChange={(e) => setUntil(e.target.value)}
              disabled={end !== 'until'} aria-label="Last day it repeats" />
          </div>
          <p className="muted" id={`${id}-note`} aria-live="polite">
            {days.length > 0 ? `Then ${days.map(dayLabel).join(' · ')}${days.length === 3 ? ' …' : ''}. ` : ''}
            Each repeat is its own post on the calendar, made two weeks ahead, which you can change on its own.
            {needsApproval ? ' Each one waits for approval.' : ''}
          </p>
        </fieldset>
      )}
    </div>
  );
}
