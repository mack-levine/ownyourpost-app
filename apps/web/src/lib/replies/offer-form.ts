// Reads the offer fields (app/ui/offer-fields.tsx) from a submitted form. Returns the offer, or what to fix in plain words.
import { normalizeKeyword } from '@sentstamp/replies/keyword';
import type { Offer } from './store';

const clip = (v: FormDataEntryValue | null, n: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, n);

export function offerFromForm(form: FormData): { offer: Offer; problems: string[] } {
  const title = clip(form.get('replies_title'), 121);
  const body = clip(form.get('replies_body'), 4001);
  const resource = clip(form.get('replies_resource_url'), 501);
  const signup = form.get('replies_signup') === 'on';
  const signupText = clip(form.get('replies_signup_text'), 301);
  const problems: string[] = [];
  if (!title) problems.push('Give the offer a title.');
  if (title.length > 120) problems.push('Keep the offer title to 120 characters.');
  if (body.length > 4000) problems.push('Keep what the page says to 4,000 characters.');
  if (resource) {
    let ok: boolean;
    try { const u = new URL(resource); ok = u.protocol === 'https:' && !u.username && !u.password; } catch { ok = false; }
    if (!ok) problems.push('The link on the page must start with https://.');
  }
  if (signup && !signupText) problems.push('Say what people agree to when they sign up.');
  if (signupText.length > 300) problems.push('Keep what people agree to under 300 characters.');
  const word = normalizeKeyword(clip(form.get('replies_word'), 40)) ?? '';
  const offer: Offer = { name: title.slice(0, 80), title, body, resource_url: resource, signup, signup_text: signup ? signupText : '', ...(word ? { word } : {}) };
  return { offer, problems };
}

/** True when the form carries an offer (the composer's Replies panel was opened and filled in). */
export const wantsOffer = (form: FormData) => form.get('replies_on') === 'on';
