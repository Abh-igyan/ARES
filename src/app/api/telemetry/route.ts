import { getEngine } from '@/engine/engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * External edge telemetry ingress.
 *
 * The route only hands the packet to the configured adapter. Schema checks,
 * sequence checks, and audit entries stay inside the ARES engine boundary.
 */
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: 'invalid JSON' }, { status: 400 });
  }

  const result = getEngine().ingestPhysicalTelemetry(body);
  if (!result.ok) {
    const status = result.reason.includes('does not accept') ? 409 : result.reason.includes('replayed') ? 409 : 400;
    return Response.json({ ok: false, error: result.reason }, { status });
  }
  return Response.json({ ok: true, sequence_number: result.sequence_number }, { status: 202 });
}
