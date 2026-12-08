/**
 * Facts the Terms and Privacy pages need that only the owner can supply, plus his sign-off.
 *
 * While any blank is empty, any value is still a placeholder, or `approved` is false, both pages
 * show a "draft" notice and stay out of search, so an unfinished page can never read as final
 * on the live site. Fill a blank only with a value the owner gave. Set `approved` only on their yes to
 * the full text.
 */
export interface LegalFacts {
  /** The owner has read and approved the text of both pages. */
  approved: boolean;
  /** Date shown as "Last updated". Change it whenever the text changes. */
  updated: string;
  /** Legal name of the person or company that runs the product. */
  operator: string;
  /** State whose law governs the terms, e.g. "New Jersey". */
  governingLaw: string;
  /** Youngest age allowed to hold an account. 0 means not decided. */
  minimumAge: number;
  /** Values shown on the page but not yet confirmed by the owner. Each one keeps the pages in draft. */
  placeholders: ReadonlyArray<'operator' | 'governingLaw' | 'minimumAge'>;
}

export const LEGAL: LegalFacts = {
  // The values for ownyourpost.io. Running your own copy? Put your own here. The pages stay in draft
  // until every blank is filled, nothing is left in placeholders, and pproved is true.
  approved: true,
  updated: '7 December 2026',
  operator: '', // Legal name of the company that runs the hosted version; not filled yet.
  governingLaw: 'New Jersey',
  minimumAge: 18,
  placeholders: ['governingLaw'], // Not confirmed yet.
};

/** Names of the blanks still empty or only placeholders, in page order. */
export function legalBlanks(facts: LegalFacts = LEGAL): string[] {
  const blanks: string[] = [];
  if (!facts.updated.trim()) blanks.push('updated');
  if (!facts.operator.trim() || facts.placeholders.includes('operator')) blanks.push('operator');
  if (!facts.governingLaw.trim() || facts.placeholders.includes('governingLaw')) blanks.push('governingLaw');
  if (!(facts.minimumAge > 0) || facts.placeholders.includes('minimumAge')) blanks.push('minimumAge');
  return blanks;
}

/** True only when the text is approved and no blank or placeholder is left. */
export function legalFinal(facts: LegalFacts = LEGAL): boolean {
  return facts.approved && legalBlanks(facts).length === 0;
}
