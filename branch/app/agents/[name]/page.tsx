'use client';

/** /agents/[name] moved: the role editor is per root now — /roots/<home>/roles/<name>. */
import { useParams } from 'next/navigation';
import { HomeRedirect } from '@/components/home-redirect';

export default function RoleMoved() {
  const name = useParams<{ name: string }>()?.name || '';
  const q = typeof location === 'undefined' ? '' : location.search;
  return <HomeRedirect rest={`/${encodeURIComponent(name)}${q}`} />;
}
