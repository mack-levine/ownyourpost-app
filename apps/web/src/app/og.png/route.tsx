import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import { brand } from '@/lib/brand';

// The 1200x630 picture X, LinkedIn, iMessage and Slack show when someone shares the home page.
// Same look as the public home page (marketing.css): warm off-white, ink headline, blue highlight, stamp mark.
// Public without sign-in (proxy.ts PUBLIC_EXACT), because link previews are fetched by the platforms' bots.
// Drawn once at build time (the fonts are read from apps/web/assets then, never at request time).
export const dynamic = 'force-static';

export async function GET() {
  const { name } = brand();
  const [bold, medium] = await Promise.all([
    readFile(join(process.cwd(), 'assets/Inter-ExtraBold.otf')),
    readFile(join(process.cwd(), 'assets/Inter-Medium.otf')),
  ]);
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', background: '#fbfaf7', color: '#14161a', fontFamily: 'Inter', padding: '64px 72px', border: '2px solid #14161a' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 18, fontSize: 38, fontWeight: 800, letterSpacing: '-0.02em' }}>
          <svg width="64" height="64" viewBox="0 0 64 64">
            <rect width="64" height="64" rx="14" fill="#2f52f5" />
            <rect x="13" y="13" width="38" height="38" rx="4" fill="none" stroke="#fff" strokeWidth="4" strokeDasharray="1 6.6" strokeLinecap="round" />
            <path d="M22 33l7 7 14-15" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {name}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', fontSize: 92, fontWeight: 800, lineHeight: 1.08, letterSpacing: '-0.035em' }}>
          <div style={{ display: 'flex' }}>Write it once.</div>
          <div style={{ display: 'flex' }}>
            <span style={{ background: '#2f52f5', color: '#fff', padding: '0 16px', borderRadius: 14 }}>Post it everywhere.</span>
          </div>
        </div>
        <div style={{ display: 'flex', fontSize: 30, fontWeight: 500, color: '#4a505c' }}>
          Instagram, Threads, YouTube, X and Bluesky post by themselves. Open source.
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      fonts: [
        { name: 'Inter', data: bold, weight: 800, style: 'normal' },
        { name: 'Inter', data: medium, weight: 500, style: 'normal' },
      ],
    },
  );
}
