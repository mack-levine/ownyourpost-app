// Record keys for posts. app.bsky.feed.post keys are TIDs: 13 base32-sortable characters encoding a
// 53-bit microsecond timestamp and a 10-bit clock id. We derive the TID from the idempotency key, so a
// retry of the same attempt writes to the same record key and Bluesky refuses the second copy.
import { createHash } from 'node:crypto';

const ALPHABET = '234567abcdefghijklmnopqrstuvwxyz';
export const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

export function encodeTid(micros: bigint, clockId: number): string {
  let v = (micros << 10n) | BigInt(clockId & 0x3ff);
  let s = '';
  for (let i = 0; i < 13; i++) {
    s = ALPHABET[Number(v & 31n)] + s;
    v >>= 5n;
  }
  return s;
}

/** Same key and slot -> same TID. The slot keeps keys near real time, as clients' TIDs are. */
export function tidForAttempt(idempotencyKey: string, slotMs: number): string {
  const h = createHash('sha256').update(idempotencyKey).digest();
  const jitterMicros = BigInt(h.readUInt32BE(0) % 1_000_000); // spread within a second of the slot
  return encodeTid(BigInt(Math.max(0, Math.floor(slotMs))) * 1000n + jitterMicros, h.readUInt16BE(4));
}
