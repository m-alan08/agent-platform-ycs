import type { MetadataRoute } from 'next';
import { SITE } from '@/lib/site';

/** The pages inside say themselves that they are not for a search (`app/layout.tsx`). */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/v1/', '/auth/', '/oauth/', '/mcp'] },
    sitemap: `${SITE}/sitemap.xml`,
  };
}
