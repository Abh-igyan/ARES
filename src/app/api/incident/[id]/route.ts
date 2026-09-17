import { getEngine } from '@/engine/engine';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Full decision record export for one incident (US-09). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const engine = getEngine();
  const inc = engine.incidentById(id);
  if (!inc) return Response.json({ ok: false, error: 'incident not found' }, { status: 404 });
  const { _cmd, ...record } = inc as typeof inc & { _cmd?: unknown };
  void _cmd;
  return new Response(JSON.stringify({ incident: record, audit_events: engine.audit.forIncident(id) }, null, 2), {
    headers: { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="${id}.json"` },
  });
}
