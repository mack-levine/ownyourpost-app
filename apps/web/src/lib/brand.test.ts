import { describe, expect, it } from 'vitest';
import { DEFAULT_PUBLIC_ORIGIN, brand, publicOrigin } from './brand.ts';

const empty = { APP_URL: '', VERCEL_URL: '', MEDIA_PUBLIC_BASE_URL: '', NEXT_PUBLIC_BRAND_NAME: '', SUPPORT_EMAIL: '' };

describe('public brand', () => {
  it('uses the staging deployment when no origin is configured', () => {
    expect(publicOrigin(empty)).toBe(DEFAULT_PUBLIC_ORIGIN);
    expect(brand(empty).mediaOrigin).toBe(DEFAULT_PUBLIC_ORIGIN);
    expect(brand(empty).supportEmail).toBe('');
  });

  it('prefers APP_URL, then the Vercel host, and keeps a separate media host and name', () => {
    expect(publicOrigin({ ...empty, VERCEL_URL: 'preview.vercel.app' })).toBe('https://preview.vercel.app');
    expect(publicOrigin({ ...empty, APP_URL: 'https://app.example/', VERCEL_URL: 'preview.vercel.app' })).toBe('https://app.example');
    const named = brand({
      ...empty,
      APP_URL: 'https://app.example',
      MEDIA_PUBLIC_BASE_URL: 'https://media.example/',
      NEXT_PUBLIC_BRAND_NAME: 'North Post',
      SUPPORT_EMAIL: 'hello@example.com',
    });
    expect(named).toEqual({
      name: 'North Post',
      origin: 'https://app.example',
      mediaOrigin: 'https://media.example',
      supportEmail: 'hello@example.com',
    });
  });
});
