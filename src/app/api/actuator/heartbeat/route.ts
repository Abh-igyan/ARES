import { getEngine } from '@/engine/engine';
import { PhysicalArduinoAssetAdapter } from '@/engine/physicalArduinoAssetAdapter';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST() {
  const engine = getEngine();
  const adapter = engine.adapter as PhysicalArduinoAssetAdapter;
  if (engine.adapter.mode !== 'HARDWARE_IN_THE_LOOP' || typeof adapter.markActuatorBridgeHeartbeat !== 'function') return Response.json({ ok: false, reason: 'physical asset mode required' }, { status: 409 });
  adapter.markActuatorBridgeHeartbeat();
  return Response.json({ ok: true });
}
