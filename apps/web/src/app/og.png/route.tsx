import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { brand } from '@/lib/brand';

// The 1200x630 picture X, LinkedIn, iMessage and Slack show when someone shares the home page.
// Same look as the public home page (marketing.css): warm off-white, heavy ink headline, stamp mark, a band of the blue.
// Public without sign-in (proxy.ts PUBLIC_EXACT), because link previews are fetched by the platforms' bots.
// Drawn once at build time (the fonts are read from apps/web/assets then, never at request time).
export const dynamic = 'force-static';

export async function GET() {
  const { name } = brand();
  const [bold, medium] = await Promise.all([
    readFile(join(process.cwd(), 'assets/LibreFranklin-Black.woff')),
    readFile(join(process.cwd(), 'assets/LibreFranklin-Medium.woff')),
  ]);
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', background: '#fbfaf7', color: '#14161a', fontFamily: 'Libre Franklin', paddingTop: 56 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, padding: '0 72px', fontSize: 38, fontWeight: 900 }}>
          <svg width="64" height="64" viewBox="0 0 64 64">
            <rect width="64" height="64" rx="14" fill="#2f52f5" />
            <rect x="13" y="13" width="38" height="38" rx="4" fill="none" stroke="#fff" strokeWidth="4" strokeDasharray="1 6.6" strokeLinecap="round" />
            <path d="M22 33l7 7 14-15" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {name}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', padding: '0 72px', fontSize: 104, fontWeight: 900, lineHeight: 1.02 }}>
          <div style={{ display: 'flex' }}>Write it once.</div>
          <div style={{ display: 'flex' }}>Post it everywhere.</div>
        </div>
        <div style={{ display: 'flex', padding: '34px 72px', borderTop: '3px solid #14161a', background: '#2f52f5', color: '#fff', fontSize: 31, fontWeight: 500, lineHeight: 1.35 }}>
          Instagram, Threads, YouTube, X, Bluesky, Telegram, Discord and Slack post by themselves. Open source.
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      fonts: [
        { name: 'Libre Franklin', data: bold, weight: 900, style: 'normal' },
        { name: 'Libre Franklin', data: medium, weight: 500, style: 'normal' },
      ],
    },
  );
}
