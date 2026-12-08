import { describe, expect, it } from 'vitest';
import { assertTransition, canTransition, derivePostStatus, IllegalTransition, TARGET_STATUSES, TRANSITIONS, type TargetStatus } from './states';

// The spec's table (docs/spec/connectors.md), written out independently of TRANSITIONS.
const ALLOWED = new Set([
  'draft>pending_approval', 'draft>scheduled', 'draft>cancelled',
  'pending_approval>approved', 'pending_approval>draft', 'pending_approval>cancelled',
  'approved>scheduled', 'approved>draft', 'approved>cancelled',
  'scheduled>at_risk', 'scheduled>publishing', 'scheduled>draft', 'scheduled>cancelled',
  'scheduled>awaiting_owner', 'awaiting_owner>published', 'awaiting_owner>scheduled', 'awaiting_owner>draft', 'awaiting_owner>cancelled',
  'at_risk>scheduled', 'at_risk>draft', 'at_risk>cancelled',
  'publishing>published', 'publishing>platform_processing', 'publishing>outcome_unknown', 'publishing>scheduled', 'publishing>failed',
  'platform_processing>published', 'platform_processing>failed', 'platform_processing>outcome_unknown', 'platform_processing>scheduled',
  'outcome_unknown>published', 'outcome_unknown>platform_processing', 'outcome_unknown>scheduled', 'outcome_unknown>failed',
  'failed>scheduled', 'failed>cancelled',
]);

describe('target state machine', () => {
  const pairs = TARGET_STATUSES.flatMap((from) => TARGET_STATUSES.map((to) => [from, to] as const));

  it.each(pairs)('%s -> %s matches the spec table', (from, to) => {
    const allowed = ALLOWED.has(`${from}>${to}`);
    expect(canTransition(from, to)).toBe(allowed);
    if (allowed) expect(() => assertTransition(from, to)).not.toThrow();
    else expect(() => assertTransition(from, to)).toThrow(IllegalTransition);
  });

  it('has no transition the spec table lacks', () => {
    const count = Object.values(TRANSITIONS).reduce((n, v) => n + v.length, 0);
    expect(count).toBe(ALLOWED.size);
  });

  it('published and cancelled are final', () => {
    expect(TRANSITIONS.published).toEqual([]);
    expect(TRANSITIONS.cancelled).toEqual([]);
  });

  it('nothing reaches published without a publish step or the owner posting it by hand', () => {
    const into = TARGET_STATUSES.filter((s) => canTransition(s, 'published'));
    expect(into.sort()).toEqual(['awaiting_owner', 'outcome_unknown', 'platform_processing', 'publishing']);
  });

  it('outcome_unknown can go to failed (a person checks a platform Own Your Post cannot search), never back to publishing', () => {
    expect(canTransition('outcome_unknown', 'failed')).toBe(true);
    expect(canTransition('outcome_unknown', 'publishing')).toBe(false);
  });
});

describe('derivePostStatus', () => {
  const cases: [TargetStatus[], string][] = [
    [[], 'draft'],
    [['draft', 'draft'], 'draft'],
    [['pending_approval', 'draft'], 'pending_approval'],
    [['approved', 'pending_approval'], 'approved'],
    [['scheduled', 'at_risk'], 'scheduled'],
    [['scheduled', 'publishing'], 'publishing'],
    [['published', 'outcome_unknown'], 'publishing'],
    [['published', 'platform_processing'], 'publishing'],
    [['published', 'scheduled'], 'publishing'],
    [['published', 'published'], 'published'],
    [['published', 'cancelled'], 'published'],
    [['published', 'failed'], 'partially_published'],
    [['failed', 'failed'], 'failed'],
    [['failed', 'scheduled'], 'failed'],
    [['cancelled', 'cancelled'], 'cancelled'],
  ];
  it.each(cases)('%j -> %s', (targets, expected) => {
    expect(derivePostStatus(targets)).toBe(expected);
  });
});
