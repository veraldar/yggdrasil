/** /layer and its three other views: the layer service's own page (../pass.ts). */
import { pass } from '../pass';

export const dynamic = 'force-dynamic';

const PATHS = new Set(['/layer', '/layer/network', '/layer/tokens', '/layer/trunk']);

export async function GET(_req: Request, { params }: { params: Promise<{ view?: string[] }> }) {
  const path = ['/layer', ...((await params).view ?? [])].join('/');
  if (!PATHS.has(path)) return new Response('not found\n', { status: 404 });
  return pass(path, 'text/html');
}
