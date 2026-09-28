import { getEngine } from '@/engine/engine';
import { PhysicalArduinoAssetAdapter } from '@/engine/physicalArduinoAssetAdapter';
import { requireEdgeAuth } from '../../../_edgeAuth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Edge bridge polls the next pending, unexpired, policy-approved actuator command. */
export async function GET(req: Request) {
  const denied = requireEdgeAuth(req, '/api/actuator/commands/next');
  if (denied) return denied;
  const engine = getEngine();
  const adapter = engine.adapter as PhysicalArduinoAssetAdapter;
  if (engine.adapter.mode !== 'HARDWARE_IN_THE_LOOP' || typeof adapter.nextActuatorCommand !== 'function') return new Response(null, { status: 204 });
  const command = adapter.nextActuatorCommand();
  return command ? Response.json(command) : new Response(null, { status: 204 });
}
