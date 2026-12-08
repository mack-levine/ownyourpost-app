import { describe, expect, it } from 'vitest';
import { signTicket, verifyTicket, type UploadTicket } from './upload-ticket';

const secret = 'test-secret-not-real';
const t: UploadTicket = {
  workspaceId: 'ws-1', userId: 'u-1', assetId: 'a-1', key: 'ws/ws-1/originals/a-1/clip.mp4',
  mime: 'video/mp4', kind: 'video', bytes: 1000, method: 'single', exp: Math.floor(Date.now() / 1000) + 60,
};

describe('upload tickets', () => {
  it('round-trips', () => {
    expect(verifyTicket(signTicket(t, secret), secret)).toEqual(t);
  });

  it('rejects a tampered body', () => {
    const [, sig] = signTicket(t, secret).split('.');
    const forged = Buffer.from(JSON.stringify({ ...t, workspaceId: 'ws-2' })).toString('base64url');
    expect(verifyTicket(`${forged}.${sig}`, secret)).toBeNull();
  });

  it('rejects another secret, garbage and expiry', () => {
    expect(verifyTicket(signTicket(t, secret), 'other')).toBeNull();
    expect(verifyTicket('nope', secret)).toBeNull();
    expect(verifyTicket(signTicket({ ...t, exp: 1 }, secret), secret)).toBeNull();
  });
});
