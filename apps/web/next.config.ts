import type { NextConfig } from 'next';

// Supabase serves sign-in, photo uploads and photo links. Freesound's file host serves the music an owner can
// mix into a video (docs/platforms/music-and-audio.md). blob: covers videos picked on this device: their
// preview, and reading them back to mix in music.
const supabase = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').origin;
  } catch {
    return '';
  }
})();
const dev = process.env.NODE_ENV !== 'production';
const MUSIC_HOST = 'https://cdn.freesound.org';

// Next.js needs inline scripts and styles to start a page; everything else is limited to this site.
const csp = [
  `default-src 'self'`,
  `script-src 'self' 'unsafe-inline'${dev ? ` 'unsafe-eval'` : ''}`,
  `style-src 'self' 'unsafe-inline'`,
  `img-src 'self' data: blob: ${supabase}`,
  `media-src 'self' blob: ${supabase} ${MUSIC_HOST}`,
  `connect-src 'self' blob: ${supabase} ${MUSIC_HOST}${dev ? ' ws:' : ''}`,
  `font-src 'self' data:`,
  `worker-src 'self'`,
  `manifest-src 'self'`,
  `object-src 'none'`,
  `base-uri 'self'`,
  `form-action 'self'`,
  `frame-ancestors 'none'`,
].join('; ');

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
];

const config: NextConfig = {
  transpilePackages: ['@sentstamp/connectors', '@sentstamp/engine', '@sentstamp/media', '@sentstamp/db', '@sentstamp/slideshow', '@sentstamp/replies'],
  serverExternalPackages: ['@aws-sdk/client-s3', '@resvg/resvg-js', '@electric-sql/pglite'],
  outputFileTracingIncludes: {
    '/*': ['../../packages/slideshow/fonts/**/*'],
  },
  // The production build checks the app only. Tests (some read the database package's test helpers, which
  // are not installed on the host) are checked by `npm run typecheck` with tsconfig.json.
  typescript: { tsconfigPath: 'tsconfig.build.json' },
  poweredByHeader: false,
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};

export default config;
