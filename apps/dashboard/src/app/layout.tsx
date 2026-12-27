import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './globals.css';
import type { Metadata } from 'next';
import { Shell } from '@/components/shell';

export const metadata: Metadata = {
  title: { default: 'Agentycs', template: '%s · Agentycs' },
  description: 'Your team’s AI agents, working together.',
  openGraph: {
    type: 'website',
    siteName: 'Agentycs',
    title: 'Agentycs',
    description: 'Your team’s AI agents, working together.',
  },
  twitter: { card: 'summary' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="font-sans text-ui">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
