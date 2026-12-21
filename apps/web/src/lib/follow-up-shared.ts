// Follow-up reply (migration 0072): what the composer and the post page share. Safe in the browser.

/** Where Own Your Post replies under its own post by itself. Mirrors follow_up_platforms() in SQL. */
export const FOLLOW_UP_PLATFORMS: ReadonlySet<string> = new Set(['x', 'bluesky', 'mastodon']);

/** Why a platform can't take a follow-up yet, in plain words. */
export function followUpWhyNot(platform: string, auto: boolean): string | null {
  if (!auto) return 'you post to this account by hand';
  if (FOLLOW_UP_PLATFORMS.has(platform)) return null;
  if (platform === 'threads') return 'Threads needs a reply permission Own Your Post doesn’t ask for yet';
  if (platform === 'instagram' || platform === 'facebook_page') return 'needs a comments permission Own Your Post doesn’t ask for yet';
  return 'Own Your Post can’t reply there yet';
}

export const FOLLOW_UP_DELAYS: readonly { minutes: number; label: string }[] = [
  { minutes: 0, label: 'Right after it posts' },
  { minutes: 5, label: '5 minutes later' },
  { minutes: 15, label: '15 minutes later' },
  { minutes: 30, label: '30 minutes later' },
  { minutes: 60, label: '1 hour later' },
  { minutes: 180, label: '3 hours later' },
  { minutes: 1440, label: '1 day later' },
];

export const FOLLOW_UP_MAX = 5000;

export interface FollowUpAsk { enabled: boolean; body: string; delay: number }

/** Reads the follow-up fields from a form. Null when the form had none (an older page). */
export function readFollowUp(form: FormData, errors: string[]): FollowUpAsk | null {
  if (form.get('follow_up_present') !== '1') return null;
  const enabled = form.get('follow_up_on') === 'on';
  const body = String(form.get('follow_up_body') ?? '').replace(/\r\n?/g, '\n').trim();
  const delay = Number(form.get('follow_up_delay') ?? 0);
  if (enabled) {
    if (!body) errors.push('Write the follow-up reply, or turn it off.');
    else if (body.length > FOLLOW_UP_MAX) errors.push(`The follow-up reply is too long (${body.length.toLocaleString('en-US')} of ${FOLLOW_UP_MAX.toLocaleString('en-US')} characters).`);
    if (!FOLLOW_UP_DELAYS.some((d) => d.minutes === delay)) errors.push('Pick when the follow-up reply goes out.');
  }
  return { enabled, body, delay: FOLLOW_UP_DELAYS.some((d) => d.minutes === delay) ? delay : 0 };
}

/** The master switch's engine_config key. Follow-ups send only while its value is exactly 'on' (see 0072). */
export const FOLLOW_UP_SWITCH = 'follow_up.enabled';
export const isSendingOn = (value: unknown): boolean => value === 'on';
