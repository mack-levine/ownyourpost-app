// Checks a webhook address when an owner adds it (migration 0042). An early, friendly refusal only: every
// delivery is checked again by safe-fetch at send time, which is what actually keeps requests off Own Your Post's
// own network, since a name can point somewhere else later.
import { isIP } from 'node:net';
import { publicAddress } from './public-address';

export type Lookup = (host: string) => Promise<{ address: string }[]>;

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/i;

export async function checkWebhookUrl(raw: string, lookup: Lookup): Promise<{ url: string } | { error: string }> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { error: 'Enter a full address that starts with https://.' };
  }
  if (url.protocol !== 'https:') return { error: 'Use an https:// address. Events are only sent over https.' };
  if (url.username || url.password) return { error: 'Take the username and password out of the address. Use the signing secret to check requests instead.' };
  if (url.hash) url.hash = '';
  const out = url.toString();
  if (out.length > 500) return { error: 'The address is over 500 characters.' };
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) {
    if (!publicAddress(host)) return { error: 'That address is not on the public internet.' };
    return { url: out };
  }
  if (!host.includes('.') || LOCAL_NAMES.test(host)) return { error: 'That address is not on the public internet.' };
  let found: { address: string }[];
  try {
    found = await lookup(host);
  } catch {
    return { error: 'That address could not be found. Check the spelling.' };
  }
  if (!found.length || found.some((a) => !publicAddress(a.address))) return { error: 'That address is not on the public internet.' };
  return { url: out };
}
