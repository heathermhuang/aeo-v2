import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import AeoApp from '@/components/aeo/AeoApp';

export async function generateMetadata(): Promise<Metadata> {
  if (
    (await cookies()).has('aeo_v2_session') ||
    (await headers()).get('host') !== 'aeo.io' ||
    process.env.AEO_PUBLIC_URL !== 'https://aeo.io'
  )
    return {};
  return {
    title: { absolute: 'AEO — Check your website for AI discovery' },
    description:
      'Check a public page for crawl access and discoverability. Connect Google Search Console to review AI impressions and clicks alongside your website traffic.',
    alternates: { canonical: 'https://aeo.io/' },
    robots: { index: true, follow: true },
  };
}

export default async function Page() {
  return <AeoApp anonymous={!(await cookies()).has('aeo_v2_session')} />;
}
