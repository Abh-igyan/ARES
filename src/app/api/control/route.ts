import { getEngine, resetEngine } from '@/engine/engine';
import { ENVELOPE } from '@/engine/config';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const json = (body: unknown, status = 200) => Response.json(body, { status });

/** Operator and demo controls. Every change still flows through the engine's gated interfaces. */
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: 'invalid JSON' }, 400);
  }
  const engine = getEngine();
  if (body.action !== 'control_intent' && req.headers.get('x-ares-pin') !== '1234') {
    return json({ ok: false, error: 'Unauthorized: invalid or missing Operator PIN. Use 1234' }, 401);
  }

  switch (body.action) {
    case 'scenario': {
      try {
        const sc = engine.startScenario(String(body.id));
        return json({ ok: true, scenario: sc.id });
      } catch (e) {
        return json({ ok: false, error: (e as Error).message }, 400);
      }
    }
    case 'control_intent': {
      if (!body.intent || typeof body.intent !== 'object') return json({ ok: false, error: 'intent object is required' }, 400);
      try {
        const result = engine.submitControlIntent(body.intent as never);
        return json(result, result.ok ? 200 : 400);
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : 'invalid control intent' }, 400);
      }
    }
    case 'approve':
    case 'reject':
      // Operator identity is recorded from the caller header until a real operator login exists (roadmap).
      return json(engine.operatorDecision(String(body.incidentId), body.action, req.headers.get('x-ares-operator')?.slice(0, 40) || 'dashboard-local'));
    case 'command': {
      const rpm = Number(body.rpm);
      if (!Number.isFinite(rpm) || rpm < 0 || rpm > ENVELOPE.rpm_max) return json({ ok: false, error: `rpm must be a number between 0 and ${ENVELOPE.rpm_max}` }, 400);
      const tamper = body.tamper ? { target_rpm: Number(body.tamperRpm ?? 3000), source: 'unknown_gateway' } : undefined;
      const rec = engine.issueCommand(Math.round(rpm), 'operator_console', tamper);
      return json({ ok: true, command_id: rec.command.command_id, status: rec.status });
    }
    case 'resume':
      return json(engine.resumeNormal());
    case 'gradual_stop':
      return json(engine.gradualStop());
    case 'healthy':
      engine.restoreHealthyAsset('Operator restored healthy asset');
      return json({ ok: true, nominal_rpm: ENVELOPE.nominal_rpm });
    case 'malformed':
      engine.injectMalformed();
      return json({ ok: true });
    case 'reset':
      engine.audit.append(engine.snapshot().t, 'SYSTEM', 'Engine reset requested from dashboard; anti-replay state and audit chain restart');
      resetEngine();
      return json({ ok: true });
    default:
      return json({ ok: false, error: `unknown action ${String(body.action)}` }, 400);
  }
}
