import type { MetadataRoute } from 'next';

/** So that a phone can put the page on its home screen, where it opens without the browser's bars. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Agentycs',
    short_name: 'Agentycs',
    description: 'Your team’s AI agents, working together.',
    id: '/',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#1b1b1a',
    theme_color: '#1b1b1a',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/logo.png', sizes: '512x512', type: 'image/png' },
    ],
  };
}
