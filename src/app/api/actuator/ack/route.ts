import { getEngine } from '@/engine/engine';
import { requireEdgeAuth } from '../../_edgeAuth';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Edge bridge reports Arduino ACK/NACK or its own local NACK. Bearer token + ACK HMAC are both required in physical mode. */
export async function POST(req: Request) {
  const denied = requireEdgeAuth(req, '/api/actuator/ack');
  if (denied) return denied;
  try {
    const result = getEngine().acceptActuatorAck(await req.json());
    return Response.json(result.ok ? { ok: true, command_id: result.ack.command_id, state: result.ack.type } : result, { status: result.ok ? 200 : 400 });
  } catch (error) {
    return Response.json({ ok: false, reason: error instanceof Error ? error.message : 'invalid actuator ACK' }, { status: 400 });
  }
}
