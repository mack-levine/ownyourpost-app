import { describe, expect, it } from 'vitest';
import { LEGAL, legalBlanks, legalFinal, type LegalFacts } from './legal';

const filled: LegalFacts = { approved: true, updated: '1 January 2027', operator: 'Example LLC', governingLaw: 'New Jersey', minimumAge: 18, placeholders: [] };

describe('legal facts', () => {
  it('is final only when approved and every blank is filled', () => {
    expect(legalFinal(filled)).toBe(true);
    expect(legalFinal({ ...filled, approved: false })).toBe(false);
    expect(legalFinal({ ...filled, operator: '  ' })).toBe(false);
    expect(legalFinal({ ...filled, governingLaw: '' })).toBe(false);
    expect(legalFinal({ ...filled, minimumAge: 0 })).toBe(false);
    expect(legalFinal({ ...filled, updated: ' ' })).toBe(false);
  });

  it('names the blanks that are still empty', () => {
    expect(legalBlanks(filled)).toEqual([]);
    expect(legalBlanks({ ...filled, operator: '', minimumAge: 0 })).toEqual(['operator', 'minimumAge']);
  });

  it('treats a placeholder as a blank', () => {
    expect(legalFinal({ ...filled, placeholders: ['governingLaw'] })).toBe(false);
    expect(legalBlanks({ ...filled, placeholders: ['governingLaw'] })).toEqual(['governingLaw']);
  });

  it('never ships as final while a blank is empty', () => {
    // Guards the live site: flipping `approved` alone must not drop the draft notice.
    if (legalBlanks(LEGAL).length > 0) expect(legalFinal(LEGAL)).toBe(false);
  });
});
