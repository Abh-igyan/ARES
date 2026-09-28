import { getEngine } from '@/engine/engine';
import { PhysicalArduinoAssetAdapter } from '@/engine/physicalArduinoAssetAdapter';
import { requireEdgeAuth } from '../../_edgeAuth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Edge bridge liveness. Only an authenticated bridge can keep actuation enabled. */
export async function POST(req: Request) {
  const denied = requireEdgeAuth(req, '/api/actuator/heartbeat');
  if (denied) return denied;
  const engine = getEngine();
  const adapter = engine.adapter as PhysicalArduinoAssetAdapter;
  if (engine.adapter.mode !== 'HARDWARE_IN_THE_LOOP' || typeof adapter.markActuatorBridgeHeartbeat !== 'function') return Response.json({ ok: false, reason: 'physical asset mode required' }, { status: 409 });
  adapter.markActuatorBridgeHeartbeat();
  return Response.json({ ok: true, actuation_enabled: adapter.supportsActuation, detail: adapter.getConnectionStatus().detail });
}
