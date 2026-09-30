import fs from 'node:fs';
import path from 'node:path';
import { ScadaSimulator, type CompromiseMode } from '../src/control_source/scadaSimulator';

// Load .env.local so ARES_CONTROL_SIGNING_KEY and settings match the backend
const envPath = path.resolve(process.cwd(), '.env.local');
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (match) {
      const key = match[1];
      const val = match[2].trim().replace(/^['"]|['"]$/g, '');
      if (key && !(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

const backend = process.env.ARES_BACKEND_URL?.trim() || 'http://localhost:3210';
const intervalMs = Math.max(250, Number(process.env.CONTROL_SOURCE_INTERVAL_MS ?? 5_000));
const targetRpm = Number(process.env.CONTROL_SOURCE_TARGET_RPM ?? 1_200);
const compromised = (process.env.CONTROL_SOURCE_COMPROMISED ?? 'none') as CompromiseMode;
const source = new ScadaSimulator({
  targetRpm,
  compromised,
  // CONTROL_SOURCE_ID is the SCADA identity; EDGE_SOURCE_ID belongs to the Arduino bridge and must not be reused here.
  sourceId: process.env.CONTROL_SOURCE_ID?.trim() || 'scada_plc_simulator',
  // Time-based start sequence so a restarted simulator is never behind ARES's last-seen sequence.
  startSequence: Date.now(),
});

async function send() {
  const intent = source.nextIntent();
  const response = await fetch(`${backend}/api/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'control_intent', intent }),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`ARES rejected intent (${response.status}): ${body}`);
  console.log(`${new Date().toISOString()} ${body}`);
}

console.log(`SCADA/PLC simulator started: ${source.sourceId} -> ${backend}; interval ${intervalMs} ms; mode ${compromised}`);
await send();
setInterval(() => void send().catch((error: unknown) => console.error(String(error))), intervalMs);
