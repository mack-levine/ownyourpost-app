import { describe, expect, it } from 'vitest';
import { offerFromForm, wantsOffer } from './offer-form';

const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };

describe('offer form', () => {
  it('reads a full offer', () => {
    const { offer, problems } = offerFromForm(form({ replies_title: " This week's menu ", replies_body: 'A\r\nB', replies_resource_url: 'https://example.com/menu', replies_signup: 'on', replies_signup_text: 'Email me pickup dates.' }));
    expect(problems).toEqual([]);
    expect(offer).toEqual({ name: "This week's menu", title: "This week's menu", body: 'A\nB', resource_url: 'https://example.com/menu', signup: true, signup_text: 'Email me pickup dates.' });
  });
  it('drops the sign-up words when there is no sign-up', () => {
    expect(offerFromForm(form({ replies_title: 'Menu', replies_signup_text: 'x' })).offer).toMatchObject({ signup: false, signup_text: '' });
  });
  it('refuses a missing title, a non-https link and a sign-up with no words', () => {
    const { problems } = offerFromForm(form({ replies_resource_url: 'http://example.com', replies_signup: 'on' }));
    expect(problems).toHaveLength(3);
    expect(offerFromForm(form({ replies_title: 'x', replies_resource_url: 'https://user:pw@example.com' })).problems).toHaveLength(1);
    expect(offerFromForm(form({ replies_title: 'x', replies_resource_url: 'javascript:alert(1)' })).problems).toHaveLength(1);
  });
  it('is only read when the panel is on', () => {
    expect(wantsOffer(form({ replies_title: 'x' }))).toBe(false);
    expect(wantsOffer(form({ replies_on: 'on' }))).toBe(true);
  });
});
