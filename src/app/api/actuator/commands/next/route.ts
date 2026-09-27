import { getEngine } from '@/engine/engine';
import { PhysicalArduinoAssetAdapter } from '@/engine/physicalArduinoAssetAdapter';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const engine = getEngine();
  const adapter = engine.adapter as PhysicalArduinoAssetAdapter;
  if (engine.adapter.mode !== 'HARDWARE_IN_THE_LOOP' || typeof adapter.nextActuatorCommand !== 'function') return new Response(null, { status: 204 });
  const command = adapter.nextActuatorCommand();
  return command ? Response.json(command) : new Response(null, { status: 204 });
}
