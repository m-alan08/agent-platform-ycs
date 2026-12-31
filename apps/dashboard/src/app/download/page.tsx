import type { Metadata } from 'next';
import { Landing } from '@/components/landing/landing';
import { ABOUT, SITE, TITLE, structured } from '@/lib/site';

const preview = { url: '/preview.png', width: 1200, height: 630, alt: 'Get your AIs talking.' };

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: ABOUT,
  // The same page is at both addresses. This is the one to be found.
  alternates: { canonical: '/' },
  robots: { index: true, follow: true, 'max-image-preview': 'large' },
  openGraph: {
    type: 'website',
    siteName: 'Agentycs',
    title: TITLE,
    description: ABOUT,
    url: `${SITE}/`,
    images: [preview],
  },
  twitter: { card: 'summary_large_image', title: TITLE, description: ABOUT, images: [preview] },
};

/**
 * The front page again, at an address that is the same for everybody. The app leads here too, and
 * whoever comes to / without a sign-in gets this one, ready to read (`deploy/server/front.mjs`).
 */
export default function DownloadPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(structured()).replace(/</g, '\\u003c') }}
      />
      <Landing />
    </>
  );
}
