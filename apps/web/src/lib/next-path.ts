// Where to send someone after they sign in. Only a path on this site is honored, so a crafted link
// can't bounce a fresh sign-in to another site.
export function safeNext(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 500) return null;
  if (!value.startsWith('/') || value.startsWith('//') || /[\\\s]/.test(value)) return null;
  if (value === '/' || /^\/(login|auth|api)(\/|\?|$)/.test(value)) return null;
  return value;
}
