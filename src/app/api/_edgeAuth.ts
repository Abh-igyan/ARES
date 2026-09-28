import { getEngine } from '@/engine/engine';
import { readSecret, safeEqual } from '@/engine/secrets';

/**
 * Bearer-token gate for the edge routes (telemetry, actuator ACK, heartbeat,
 * command poll). The token is shared between ARES and the Python bridge only.
 * A failed check is recorded as a SECURITY event so attacks are visible.
 */
export function requireEdgeAuth(req: Request, route: string): Response | undefined {
  const header = req.headers.get('authorization') ?? '';
  const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const expected = readSecret('ARES_EDGE_API_TOKEN').value;
  if (presented && safeEqual(presented, expected)) return undefined;
  const engine = getEngine();
  engine.noteUnauthenticatedRequest(route, presented ? 'invalid bearer token' : 'missing bearer token');
  return Response.json({ ok: false, error: 'unauthorized: valid edge bearer token required' }, { status: 401 });
}
