import { getEngine } from '@/engine/engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    const result = getEngine().acceptActuatorAck(await req.json());
    return Response.json(result, { status: result.ok ? 200 : 400 });
  } catch (error) {
    return Response.json({ ok: false, reason: error instanceof Error ? error.message : 'invalid actuator ACK' }, { status: 400 });
  }
}
