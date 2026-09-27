import { ScadaSimulator } from '@/control_source/scadaSimulator';
import { getEngine } from '@/engine/engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Dashboard convenience boundary. It creates the same signed external intent as the SCADA process. */
export async function POST(req: Request) {
  let body: { target_rpm?: number; compromised?: 'none' | 'unsafe' | 'tampered_signature' };
  try { body = await req.json(); } catch { return Response.json({ ok: false, error: 'invalid JSON' }, { status: 400 }); }
  const target = Number(body.target_rpm ?? 1400);
  if (!Number.isFinite(target)) return Response.json({ ok: false, error: 'target_rpm must be numeric' }, { status: 400 });
  const intent = new ScadaSimulator({ targetRpm: target, compromised: body.compromised ?? 'none' }).nextIntent();
  try {
    return Response.json({ ...getEngine().submitControlIntent(intent), intent_id: intent.intent_id });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : 'control source failed' }, { status: 400 });
  }
}
