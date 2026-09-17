'use client';

export async function control(body: Record<string, unknown>) {
  const res = await fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return res.json();
}

export const fmt = (x: number | undefined, d = 0) => (x === undefined || Number.isNaN(x) ? '-' : x.toFixed(d));
export const pretty = (s?: string) => (s ? s.replaceAll('_', ' ') : '');
