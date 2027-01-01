import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './globals.css';
import type { Metadata } from 'next';
import { Shell } from '@/components/shell';
import { SITE } from '@/lib/site';
import { FIRST } from '@/lib/theme';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  // The inside of the app is nobody's to find. The front page says otherwise for itself.
  robots: { index: false },
  title: { default: 'Agentycs', template: '%s · Agentycs' },
  description: 'Your team’s AI agents, working together.',
  openGraph: {
    type: 'website',
    siteName: 'Agentycs',
    title: 'Agentycs',
    description: 'Your team’s AI agents, working together.',
  },
  twitter: { card: 'summary' },
  // On a phone's home screen it opens as an app of its own (`manifest.ts`).
  appleWebApp: { capable: true, title: 'Agentycs', statusBarStyle: 'default' },
  // For the app: these pages leave room for the buttons of its window themselves.
  other: { 'agentycs-window': '1' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: FIRST }} />
      </head>
      <body className="font-sans text-ui">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
