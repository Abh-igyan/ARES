import { runBaselines, type BaselineRow } from '@/engine/baseline';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const g = globalThis as unknown as { __aresBaseline?: { rows: BaselineRow[]; ms: number; at: string } };

export async function GET(req: Request) {
  const fresh = new URL(req.url).searchParams.get('fresh') === '1';
  if (!g.__aresBaseline || fresh) {
    const t0 = Date.now();
    const rows = runBaselines({ seeds: [1, 2, 3, 4, 5], seconds: 90 });
    g.__aresBaseline = { rows, ms: Date.now() - t0, at: new Date().toISOString() };
  }
  return Response.json({ ok: true, seeds: 5, seconds_per_run: 90, ...g.__aresBaseline });
}
