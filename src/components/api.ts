'use client';

export async function control(body: Record<string, unknown>) {
  const pin = typeof window !== 'undefined' ? localStorage.getItem('ares_pin') || '' : '';
  const res = await fetch('/api/control', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ares-pin': pin }, body: JSON.stringify(body) });
  return res.json();
}

export const fmt = (x: number | undefined, d = 0) => (x === undefined || Number.isNaN(x) ? '-' : x.toFixed(d));
export const pretty = (s?: string) => (s ? s.replaceAll('_', ' ') : '');
