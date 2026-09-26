import { getEngine } from '@/engine/engine';
import { PhysicalArduinoAssetAdapter } from '@/engine/physicalArduinoAssetAdapter';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST() {
  const engine = getEngine();
  if (!(engine.adapter instanceof PhysicalArduinoAssetAdapter)) return Response.json({ ok: false, reason: 'physical asset mode required' }, { status: 409 });
  engine.adapter.markActuatorBridgeHeartbeat();
  return Response.json({ ok: true });
}
