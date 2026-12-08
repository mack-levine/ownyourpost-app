import { describe, expect, it } from 'vitest';
import { clock, creditLine, MIN_TRACK_MS, searchUrl, toTrack, toTracks, withCredit } from './music';

const raw = (over: Record<string, unknown> = {}) => ({
  id: '53e8e2cd-1007-4f65-8ea0-add7f4bce6f1',
  title: 'Funky - Upbeat Loop',
  creator: 'Mativve',
  license: 'by',
  license_version: '4.0',
  license_url: 'https://creativecommons.org/licenses/by/4.0/',
  foreign_landing_url: 'https://freesound.org/people/Mativve/sounds/384932',
  url: 'https://cdn.freesound.org/previews/384/384932_7190944-hq.mp3',
  duration: 32078,
  ...over,
});

describe('searchUrl', () => {
  it('asks Openverse for CC0 and CC BY tracks from Freesound', () => {
    const u = searchUrl('  happy   guitar ')!;
    expect(u.origin + u.pathname).toBe('https://api.openverse.org/v1/audio/');
    expect(u.searchParams.get('q')).toBe('happy guitar');
    expect(u.searchParams.get('license')).toBe('cc0,by');
    expect(u.searchParams.get('source')).toBe('freesound');
    expect(u.searchParams.get('format')).toBe('json');
  });
  it('returns null for empty words and cuts long ones', () => {
    expect(searchUrl('   ')).toBeNull();
    expect(searchUrl('x'.repeat(200))!.searchParams.get('q')).toHaveLength(80);
  });
});

describe('toTrack', () => {
  it('keeps a CC BY track with a Freesound file', () => {
    expect(toTrack(raw())).toMatchObject({ license: 'by', licenseVersion: '4.0', durationMs: 32078, creator: 'Mativve' });
  });
  it('keeps CC0', () => {
    expect(toTrack(raw({ license: 'cc0', license_version: '1.0' }))?.license).toBe('cc0');
  });
  it.each(['by-sa', 'by-nc', 'by-nd', 'pdm', undefined])('drops license %s', (license) => {
    expect(toTrack(raw({ license }))).toBeNull();
  });
  it('drops files on hosts the browser cannot read, and plain http', () => {
    expect(toTrack(raw({ url: 'https://prod-1.storage.jamendo.com/?trackid=1&format=mp32' }))).toBeNull();
    expect(toTrack(raw({ url: 'http://cdn.freesound.org/previews/1.mp3' }))).toBeNull();
    expect(toTrack(raw({ url: 'javascript:alert(1)' }))).toBeNull();
  });
  it('drops clips shorter than ten seconds and ones with no length', () => {
    expect(toTrack(raw({ duration: MIN_TRACK_MS - 1 }))).toBeNull();
    expect(toTrack(raw({ duration: null }))).toBeNull();
  });
  it('drops results missing the license or source page', () => {
    expect(toTrack(raw({ license_url: null }))).toBeNull();
    expect(toTrack(raw({ foreign_landing_url: 'not a url' }))).toBeNull();
    expect(toTrack(null)).toBeNull();
  });
});

describe('toTracks', () => {
  it('skips bad and repeated results', () => {
    const body = { results: [raw(), raw(), raw({ id: 'x2', license: 'by-sa' }), raw({ id: 'x3', license: 'cc0' })] };
    expect(toTracks(body).map((t) => t.id)).toEqual(['53e8e2cd-1007-4f65-8ea0-add7f4bce6f1', 'x3']);
  });
  it('copes with a body that is not a result list', () => {
    expect(toTracks(null)).toEqual([]);
    expect(toTracks({ results: 'no' })).toEqual([]);
  });
});

describe('credit', () => {
  const by = {
    license: 'by' as const, licenseVersion: '4.0', title: 'Funky - Upbeat Loop', creator: 'Mativve',
    pageUrl: 'https://freesound.org/people/Mativve/sounds/384932', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  };
  const line = 'Music: "Funky - Upbeat Loop" by Mativve (https://freesound.org/people/Mativve/sounds/384932), edited, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/';
  it('CC BY gets a line naming the source, the license and the change; CC0 none', () => {
    expect(creditLine(by)).toBe(line);
    expect(creditLine({ ...by, license: 'cc0' })).toBeNull();
  });
  it('adds the line after the wording, once', () => {
    expect(withCredit('Mail day!', null, line)).toBe(`Mail day!\n\n${line}`);
    expect(withCredit(`Mail day!\n\n${line}`, null, line)).toBe(`Mail day!\n\n${line}`);
    expect(withCredit('', null, line)).toBe(line);
  });
  it('swaps one credit for another and takes it off again', () => {
    const other = 'Music: "Calm" by Someone (CC BY 3.0)';
    expect(withCredit(`Mail day!\n\n${line}`, line, other)).toBe(`Mail day!\n\n${other}`);
    expect(withCredit(`Mail day!\n\n${line}`, line, null)).toBe('Mail day!');
  });
  it('leaves the wording alone when the old credit was edited away', () => {
    expect(withCredit('Mail day!', line, null)).toBe('Mail day!');
  });
});

describe('clock', () => {
  it('shows minutes and seconds', () => {
    expect(clock(32_078)).toBe('0:32');
    expect(clock(247_000)).toBe('4:07');
    expect(clock(-5)).toBe('0:00');
  });
});
