import { getEngine } from '@/engine/engine';
import { PhysicalArduinoAssetAdapter } from '@/engine/physicalArduinoAssetAdapter';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET() {
  const engine = getEngine();
  if (!(engine.adapter instanceof PhysicalArduinoAssetAdapter)) return new Response(null, { status: 204 });
  const command = engine.adapter.nextActuatorCommand();
  return command ? Response.json(command) : new Response(null, { status: 204 });
}
