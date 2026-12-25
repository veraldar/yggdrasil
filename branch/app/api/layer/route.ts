/** GET /api/layer: the layer's snapshot (contract v1, its /v1.json), for the page to refresh from. */
import { pass } from '../../layer/pass';

export const dynamic = 'force-dynamic';

export const GET = () => pass('/v1.json', 'application/json');
