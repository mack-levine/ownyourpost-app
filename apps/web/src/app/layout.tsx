import type { Metadata, Viewport } from 'next';
import { brand } from '@/lib/brand';
import './globals.css';

export function generateMetadata(): Metadata {
  const { name } = brand();
  return {
    title: { default: name, template: `%s · ${name}` },
    description: 'Every social media post, for every business.',
    robots: { index: false, follow: false },
    manifest: '/manifest.webmanifest',
    icons: { apple: '/icons/180' },
    appleWebApp: { capable: true, title: name },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#f7f7f8' }, { media: '(prefers-color-scheme: dark)', color: '#0d0d10' }],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#main">Skip to the main content</a>
        {children}
      </body>
    </html>
  );
}
