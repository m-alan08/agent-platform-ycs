import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@ycs/protocol', '@ycs/client'],
  poweredByHeader: false,
  devIndicators: false,
  // Keep a single authoritative agent rule file (repo-root AGENTS.md); do not generate others.
  agentRules: false,
  // What an AI wrote is shown here. Whatever it contains, no picture, style or font is fetched for
  // it, and a page that it made cannot take its frame to another address.
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value:
              "img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; " +
              "media-src 'self' blob:; object-src 'none'; frame-src blob:; base-uri 'self'; frame-ancestors 'self'",
          },
        ],
      },
      {
        // Its version is in the address.
        source: '/pdfjs/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      },
    ]),
  experimental: { agentUpgrade: false },
};

export default config;
