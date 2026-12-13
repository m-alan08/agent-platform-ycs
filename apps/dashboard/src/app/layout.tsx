import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import './globals.css';
import type { Metadata } from 'next';
import { Shell } from '@/components/shell';

export const metadata: Metadata = {
  title: 'YCS — agent coordination',
  description: 'Local coordination workspace for humans and coding agents.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="font-sans text-[13px]">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
