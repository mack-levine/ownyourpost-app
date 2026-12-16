import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CAPABILITIES, getCapabilities, PLATFORMS, postTypeCapability } from './index';

const DOC_FILE: Record<string, string> = { facebook_page: 'facebook-pages', google_business: 'google-business-profile' };

describe('capabilities', () => {
  it('covers all 16 platforms, each keyed by its own name and dated from its doc', () => {
    expect(PLATFORMS).toHaveLength(16);
    for (const p of PLATFORMS) {
      const c = getCapabilities(p);
      expect(c.platform).toBe(p);
      // checkedAt must match the date at the top of docs/platforms/<platform>.md.
      const doc = readFileSync(new URL(`../../../../docs/platforms/${DOC_FILE[p] ?? p}.md`, import.meta.url), 'utf8');
      expect(c.checkedAt).toBe(/^Checked: (\d{4}-\d{2}-\d{2})/m.exec(doc)?.[1]);
      expect(c.docUrl).toMatch(/^https:\/\//);
      expect(c.postTypes.length).toBeGreaterThan(0);
      // Discord says its limits must not be hard-coded; its answers say when to wait. Substack and Reddit are posted by hand, through no API.
      if (!['discord', 'substack', 'reddit'].includes(p)) expect(c.quota.length).toBeGreaterThan(0);
    }
  });

  it('has sane media and caption bounds', () => {
    for (const c of Object.values(CAPABILITIES)) {
      for (const pt of c.postTypes) {
        expect(pt.media.min).toBeLessThanOrEqual(pt.media.max);
        if (pt.media.max > 0) expect(pt.media.specs.length).toBeGreaterThan(0);
        for (const s of pt.media.specs) {
          expect(s.aspectRatios.min).toBeLessThanOrEqual(s.aspectRatios.max);
          expect(s.maxBytes).toBeGreaterThan(0);
          if (s.minDurationMs !== undefined && s.maxDurationMs !== undefined) expect(s.minDurationMs).toBeLessThan(s.maxDurationMs);
        }
        if (pt.caption) expect(pt.caption.max).toBeGreaterThan(0);
      }
    }
  });

  it('records the platform facts the engine depends on', () => {
    expect(CAPABILITIES.tiktok.requiresHumanConsentPerPost).toBe(true);
    expect(CAPABILITIES.youtube.requiresHumanConsentPerPost).toBe(true);
    expect(CAPABILITIES.instagram.requiresHumanConsentPerPost).toBe(false);
    expect(CAPABILITIES.linkedin.canReadBackPost).toBe(false);
    expect(CAPABILITIES.tiktok.requiredUi).toContain('privacy_dropdown_no_default');
    expect(CAPABILITIES.tiktok.requiredChoices).toEqual(['privacyLevel']);
    expect(CAPABILITIES.instagram.disclosureField).toBe('is_ai_generated');
    expect(CAPABILITIES.tiktok.disclosureField).toBe('is_aigc');
    expect(CAPABILITIES.youtube.disclosureField).toBe('status.containsSyntheticMedia');
    expect(CAPABILITIES.x.disclosureField).toBe('made_with_ai');
    expect(CAPABILITIES.bluesky.disclosureField).toBeUndefined();
    expect(postTypeCapability(CAPABILITIES.bluesky, 'text')?.caption).toMatchObject({ unit: 'graphemes', max: 300, maxBytes: 3000 });
    expect(postTypeCapability(CAPABILITIES.x, 'text')?.caption).toMatchObject({ unit: 'x_weighted', max: 280 });
    expect(postTypeCapability(CAPABILITIES.youtube, 'video')?.title).toEqual({ max: 100, required: false });
    expect(CAPABILITIES.youtube.requiredChoices).toEqual(['privacyStatus', 'madeForKids']);
    expect(CAPABILITIES.youtube.quota).toContainEqual(expect.objectContaining({ bucket: 'videos.insert', limit: 100, window: 'calendar_day_pt' }));
    expect(CAPABILITIES.x.quota).toContainEqual(expect.objectContaining({ limit: 100, window: 'per_15_min' }));
  });
});
