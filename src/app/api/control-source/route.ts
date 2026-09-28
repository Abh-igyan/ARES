import { ScadaSimulator, type CompromiseMode } from '@/control_source/scadaSimulator';
import { getEngine } from '@/engine/engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MODES: CompromiseMode[] = ['none', 'unsafe', 'tampered_signature', 'tampered_channel', 'unauthorized_source', 'replay', 'stale', 'wrong_asset', 'malformed'];

/**
 * Dashboard convenience boundary. One SCADA simulator instance lives for the
 * server process so its sequence numbers keep increasing like a real PLC's
 * would; a new instance per request would replay sequence 1001 forever.
 */
const g = globalThis as unknown as { __aresScada?: ScadaSimulator };
function scada() {
  if (!g.__aresScada) g.__aresScada = new ScadaSimulator({ startSequence: Date.now() });
  return g.__aresScada;
}

export async function POST(req: Request) {
  let body: { target_rpm?: number; compromised?: string };
  try { body = await req.json(); } catch { return Response.json({ ok: false, error: 'invalid JSON' }, { status: 400 }); }
  const target = Number(body.target_rpm ?? 1400);
  if (!Number.isFinite(target)) return Response.json({ ok: false, error: 'target_rpm must be numeric' }, { status: 400 });
  const mode = (MODES.includes(body.compromised as CompromiseMode) ? body.compromised : 'none') as CompromiseMode;
  const intent = scada().nextIntent(target, mode);
  try {
    const result = getEngine().submitControlIntent(intent);
    return Response.json({ ...result, intent_id: intent.intent_id, mode, failed_checks: result.trust.checks.filter((c) => !c.passed).map((c) => c.name) });
  } catch (error) {
    return Response.json({ ok: false, mode, intent_id: intent.intent_id, error: error instanceof Error ? error.message : 'control source failed' }, { status: 400 });
  }
}
