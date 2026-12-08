// Seeded randomness and named behavior presets for the fake platform.

export type Rng = () => number;

/** FNV-1a, 32-bit. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: small, fast, good enough for test fault injection. Returns values in [0, 1). */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Independent stream per (seed, parts...), so outcomes don't depend on call interleaving. */
export function createRng(seed: number | string, ...parts: (string | number)[]): Rng {
  return mulberry32(hashString([seed, ...parts].join('\u0000')));
}

// ---------- Faults ----------

export type FaultKind =
  | 'rate_limit' | 'server_error' | 'processing' | 'partial_carousel' | 'token_expired'
  | 'lost_response' | 'media_out_of_spec' | 'policy_hold' | 'forced_disclosure' | 'permanent';

/** One scripted or drawn outcome for a publish call. Omitted fields are filled from the account behavior. */
export type Fault =
  | { kind: 'ok' }
  | { kind: 'rate_limit'; retryAfterMs?: number }
  | { kind: 'server_error'; mayHavePublished?: boolean; stored?: boolean }
  | { kind: 'processing'; checks?: number }
  | { kind: 'partial_carousel'; failedIndex?: number }
  | { kind: 'token_expired' }
  | { kind: 'lost_response'; via?: 'error' | 'throw' }
  | { kind: 'media_out_of_spec' }
  | { kind: 'policy_hold'; checks?: number }
  | { kind: 'forced_disclosure' }
  | { kind: 'permanent' };

export const FAULT_ORDER: readonly FaultKind[] = [
  'rate_limit', 'server_error', 'processing', 'partial_carousel', 'token_expired',
  'lost_response', 'media_out_of_spec', 'policy_hold', 'forced_disclosure', 'permanent',
];

export interface AccountBehavior {
  /** Return the existing post when an idempotency key repeats. Many real platforms don't. */
  honorIdempotency: boolean;
  /** Probability per publish call; the remainder succeeds. */
  faultRates: Partial<Record<FaultKind, number>>;
  retryAfterMs: number;
  /** Status checks that return processing before published. */
  processingChecks: number;
  /** Status checks a policy hold lasts before it clears. */
  policyHoldChecks: number;
  /** Share of server errors that happen after the platform may have stored the post. */
  maybePublishedShare: number;
  /** Of those, share where the post really was stored. */
  storedWhenMaybe: number;
  /** Share of lost responses that surface as a thrown network error instead of an error result. */
  lostResponseThrowShare: number;
  /** Posts per rolling window per account; beyond it publish is refused with a retry time. */
  postLimit?: { max: number; windowMs: number };
  /** After a token expiry, every call fails until refresh() (The owner reconnecting). */
  stickyTokenExpiry: boolean;
}

export const DEFAULT_BEHAVIOR: AccountBehavior = {
  honorIdempotency: false,
  stickyTokenExpiry: true,
  faultRates: {},
  retryAfterMs: 60_000,
  processingChecks: 3,
  policyHoldChecks: 2,
  maybePublishedShare: 0.5,
  storedWhenMaybe: 0.5,
  lostResponseThrowShare: 0.5,
};

export const SCENARIOS = {
  healthy: {},
  slow: { faultRates: { processing: 0.7 }, processingChecks: 5 },
  flaky: { faultRates: { rate_limit: 0.05, server_error: 0.08, processing: 0.2, lost_response: 0.03 } },
  chaos: {
    faultRates: {
      rate_limit: 0.08, server_error: 0.1, processing: 0.15, partial_carousel: 0.03, token_expired: 0.01,
      lost_response: 0.05, media_out_of_spec: 0.03, policy_hold: 0.03, forced_disclosure: 0.01, permanent: 0.01,
    },
    processingChecks: 2,
    policyHoldChecks: 2,
  },
  tight_quota: { postLimit: { max: 5, windowMs: 86_400_000 } },
} satisfies Record<string, Partial<AccountBehavior>>;

export type ScenarioName = keyof typeof SCENARIOS;

export function scenario(name: ScenarioName, overrides: Partial<AccountBehavior> = {}): AccountBehavior {
  return mergeBehavior(mergeBehavior(DEFAULT_BEHAVIOR, SCENARIOS[name]), overrides);
}

/** faultRates in `over` replace the base rates as a whole. */
export function mergeBehavior(base: AccountBehavior, over: Partial<AccountBehavior>): AccountBehavior {
  return { ...base, ...over, faultRates: { ...(over.faultRates ?? base.faultRates) } };
}

/** Draw a fault kind from the account's rates. */
export function drawFault(rng: Rng, b: AccountBehavior): Fault {
  const r = rng();
  let acc = 0;
  for (const kind of FAULT_ORDER) {
    acc += b.faultRates[kind] ?? 0;
    if (r < acc) return { kind } as Fault;
  }
  return { kind: 'ok' };
}

/** Fill a fault's unset fields from the behavior, drawing where the behavior gives a share. */
export function resolveFault(f: Fault, rng: Rng, b: AccountBehavior): Fault {
  switch (f.kind) {
    case 'rate_limit': return { kind: f.kind, retryAfterMs: f.retryAfterMs ?? b.retryAfterMs };
    case 'server_error': {
      const mayHavePublished = f.mayHavePublished ?? rng() < b.maybePublishedShare;
      const stored = mayHavePublished && (f.stored ?? rng() < b.storedWhenMaybe);
      return { kind: f.kind, mayHavePublished, stored };
    }
    case 'processing': return { kind: f.kind, checks: f.checks ?? b.processingChecks };
    case 'policy_hold': return { kind: f.kind, checks: f.checks ?? b.policyHoldChecks };
    case 'lost_response': return { kind: f.kind, via: f.via ?? (rng() < b.lostResponseThrowShare ? 'throw' : 'error') };
    default: return f;
  }
}
