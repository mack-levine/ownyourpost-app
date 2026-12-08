import { createHash } from 'node:crypto';

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** Line endings as platforms store them: a browser's text box sends CRLF, and a post should carry LF only. */
export const lfOnly = (text: string) => text.replace(/\r\n?/g, '\n');

/** Hash used by findExisting: NFC-normalized, LF line endings, trimmed. Engine and connectors must agree on it. */
export function captionHash(caption: string): string {
  return sha256(lfOnly(caption).normalize('NFC').trim());
}

/** Spec: sha256(target_id + ':' + attempt_generation). */
export function idempotencyKey(targetId: string, generation: number): string {
  return sha256(`${targetId}:${generation}`);
}
