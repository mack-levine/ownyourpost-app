import { ImageResponse } from 'next/og';
import type { NextRequest } from 'next/server';

// The app icon as a PNG, for the home-screen install, the notification icon and Apple's touch icon.
// Same drawing as app/icon.svg: a stamp with a check mark. The blue runs to the edge so phones can mask it.
const SIZES = new Set([96, 180, 192, 512]);

export async function GET(_req: NextRequest, ctx: RouteContext<'/icons/[size]'>) {
  const size = Number((await ctx.params).size);
  if (!SIZES.has(size)) return new Response('Not found', { status: 404 });
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#1f4fbf' }}>
        <svg width={size * 0.72} height={size * 0.72} viewBox="10 10 44 44">
          <rect x="13" y="13" width="38" height="38" rx="4" fill="none" stroke="#fff" strokeWidth="4" strokeDasharray="1 6.6" strokeLinecap="round" />
          <path d="M22 33l7 7 14-15" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    ),
    { width: size, height: size },
  );
}
