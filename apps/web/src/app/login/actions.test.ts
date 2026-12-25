import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { appOrigin, serverEnv, signInWithOtp, mayCreateAccount } = vi.hoisted(() => ({
  appOrigin: vi.fn(),
  serverEnv: vi.fn(),
  signInWithOtp: vi.fn(),
  mayCreateAccount: vi.fn(),
}));

vi.mock('@/lib/platform-apps', () => ({ appOrigin }));
vi.mock('@/lib/env', () => ({ serverEnv }));
vi.mock('@/lib/signups', () => ({ mayCreateAccount }));
vi.mock('@/lib/supabase/server', () => ({ userClient: async () => ({ auth: { signOut: async () => undefined } }) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { signInWithOtp } }),
}));

const { sendSignInLink } = await import('./actions');

const PREVIEW = 'https://sentstamp-staging-mack-levine-s-projects.vercel.app';
const PUBLIC = 'https://ownyourpost.io';

const env = {
  APP_URL: PREVIEW,
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  SUPABASE_SECRET_KEY: 'sb_secret_test',
};

function form(email: string, next?: string) {
  const data = new FormData();
  data.set('email', email);
  if (next !== undefined) data.set('next', next);
  return data;
}

describe('sendSignInLink redirect', () => {
  beforeEach(() => {
    appOrigin.mockReset();
    serverEnv.mockReset();
    signInWithOtp.mockReset();
    mayCreateAccount.mockReset();
    serverEnv.mockReturnValue(env);
    mayCreateAccount.mockResolvedValue(true);
    signInWithOtp.mockResolvedValue({ error: null });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('asks Supabase to return to the public origin, not the preview APP_URL', async () => {
    appOrigin.mockResolvedValue(PUBLIC);
    await expect(sendSignInLink({ status: 'idle' }, form('owner@example.com'))).resolves.toEqual({
      status: 'sent',
      email: 'owner@example.com',
    });
    expect(signInWithOtp).toHaveBeenCalledWith({
      email: 'owner@example.com',
      options: { emailRedirectTo: `${PUBLIC}/auth/confirm`, shouldCreateUser: true },
    });
  });

  it('keeps a same-site next path on the public confirm URL', async () => {
    appOrigin.mockResolvedValue(PUBLIC);
    await sendSignInLink({ status: 'idle' }, form('owner@example.com', '/w/abc/accounts'));
    expect(signInWithOtp.mock.calls[0]?.[0].options.emailRedirectTo).toBe(
      `${PUBLIC}/auth/confirm?next=${encodeURIComponent('/w/abc/accounts')}`,
    );
  });

  it('falls back to APP_URL when the public origin cannot be read', async () => {
    appOrigin.mockRejectedValue(new Error('engine_config unavailable'));
    await sendSignInLink({ status: 'idle' }, form('owner@example.com'));
    expect(signInWithOtp.mock.calls[0]?.[0].options.emailRedirectTo).toBe(`${PREVIEW}/auth/confirm`);
  });

  it('does not send a link for an invalid address', async () => {
    await expect(sendSignInLink({ status: 'idle' }, form('not-an-email'))).resolves.toEqual({
      status: 'invalid',
      email: 'not-an-email',
    });
    expect(appOrigin).not.toHaveBeenCalled();
    expect(signInWithOtp).not.toHaveBeenCalled();
  });
});
