import { getEngine } from '@/engine/engine';
import { explainIncident } from '@/engine/explain';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request) {
  const { incidentId } = (await req.json().catch(() => ({}))) as { incidentId?: string };
  const inc = incidentId ? getEngine().incidentById(incidentId) : undefined;
  if (!inc) return Response.json({ ok: false, error: 'incident not found' }, { status: 404 });
  const exp = await explainIncident(inc);
  inc.explanation = { text: exp.text, source: exp.source };
  return Response.json({ ok: true, ...exp });
}
