'use client';

import { useState } from 'react';
import type { EngineSnapshot } from '@/engine/engine';

/**
 * Controlled cyber-attack demonstrations. Every button sends the exact wire
 * message a specific attacker would send. ARES must reject it before anything
 * reaches the actuator, and the Security events list shows: attack -> failed
 * check -> decision -> audit id -> actuator outcome.
 */
const ATTACKS: { id: string; label: string; hint: string; mode?: string; kind: 'intent' | 'ack' | 'telemetry' | 'heartbeat' }[] = [
  { id: 'unauthorized_source', label: 'Unauthorized source', hint: 'valid key, unknown identity', mode: 'unauthorized_source', kind: 'intent' },
  { id: 'tampered_signature', label: 'Tampered target', hint: 'target rewritten after signing', mode: 'tampered_signature', kind: 'intent' },
  { id: 'tampered_channel', label: 'Tampered channel', hint: 'channel flipped to local after signing', mode: 'tampered_channel', kind: 'intent' },
  { id: 'replay', label: 'Replayed sequence', hint: 'previous intent resent verbatim', mode: 'replay', kind: 'intent' },
  { id: 'stale', label: 'Stale intent', hint: 'signed 30 s ago', mode: 'stale', kind: 'intent' },
  { id: 'unsafe', label: 'Over-limit target', hint: '2500 rpm from an authorized source', mode: 'unsafe', kind: 'intent' },
  { id: 'wrong_asset', label: 'Wrong asset', hint: 'signed for MOTOR-99', mode: 'wrong_asset', kind: 'intent' },
  { id: 'malformed', label: 'Malformed intent', hint: 'NaN target and sequence', mode: 'malformed', kind: 'intent' },
  { id: 'forged_ack', label: 'Forged ACK (no token)', hint: 'LAN client posts an ACK', kind: 'ack' },
  { id: 'spoofed_telemetry', label: 'Spoofed telemetry (no token)', hint: 'LAN client posts rpm 0', kind: 'telemetry' },
  { id: 'spoofed_heartbeat', label: 'Spoofed heartbeat (no token)', hint: 'tries to keep actuation enabled', kind: 'heartbeat' },
];

type Result = { attack: string; ok: boolean; text: string };

export default function CyberAttackPanel({ snap }: { snap: EngineSnapshot }) {
  const [last, setLast] = useState<Result>();
  const [busy, setBusy] = useState<string>();

  const run = async (a: (typeof ATTACKS)[number]) => {
    setBusy(a.id);
    try {
      if (a.kind === 'intent') {
        const r = await fetch('/api/control-source', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target_rpm: 1400, compromised: a.mode }) });
        const b = (await r.json()) as { ok?: boolean; decision?: string; status?: string; failed_checks?: string[]; error?: string; intent_id?: string };
        const blocked = !b.ok || b.decision === 'REJECT' || b.status === 'QUARANTINED' || b.status === 'REJECTED';
        setLast({ attack: a.label, ok: blocked, text: b.ok ? `${b.intent_id}: decision ${b.decision}, status ${b.status}${b.failed_checks?.length ? `, failed ${b.failed_checks.join(', ')}` : ''}` : `rejected at the boundary: ${b.error}` });
      } else if (a.kind === 'ack') {
        const r = await fetch('/api/actuator/ack', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ protocol_version: 1, type: 'ACK', command_id: 'FORGED', asset_id: snap.asset.id, sequence: 1, status: 'ACCEPTED', target_rpm: 1800, timestamp: new Date().toISOString() }) });
        setLast({ attack: a.label, ok: r.status === 401, text: `HTTP ${r.status}: ${(await r.json()).error ?? 'accepted?!'}` });
      } else if (a.kind === 'telemetry') {
        const r = await fetch('/api/telemetry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ event_id: 'X', asset_id: snap.asset.id, timestamp: new Date().toISOString(), sequence_number: 9e15, rpm: 0, rpm_pulses: 0, vibration_events_per_sec: 0, source_id: 'attacker' }) });
        setLast({ attack: a.label, ok: r.status === 401, text: `HTTP ${r.status}: ${(await r.json()).error ?? 'accepted?!'}` });
      } else {
        const r = await fetch('/api/actuator/heartbeat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
        setLast({ attack: a.label, ok: r.status === 401, text: `HTTP ${r.status}: ${(await r.json()).error ?? (await r.text())}` });
      }
    } catch (e) {
      setLast({ attack: a.label, ok: false, text: `request failed: ${String(e)}` });
    } finally {
      setBusy(undefined);
    }
  };

  const sec = snap.security;
  const demoKeys = sec.secrets.filter((s) => !s.configured);

  return (
    <div className="panel" style={{ border: '1px solid var(--crit)', background: '#1c1616', marginTop: 12 }}>
      <div className="panel-title" style={{ color: 'var(--crit)' }}>
        External Threat Vectors (Simulation) <span className="tag policy" style={{ marginLeft: 12 }}>Blocked at Edge</span>
        <span className="spacer" />
        <span className={`small ${sec.audit_chain.ok ? 'good' : 'bad'}`} title={`chain ${sec.audit_chain.chain_id} head ${sec.audit_chain.head}`}>
          audit chain {sec.audit_chain.ok ? 'intact' : `BROKEN at ${sec.audit_chain.broken_at}`} · {sec.audit_chain.checked} records
        </span>
      </div>
      <div className="muted small" style={{ marginBottom: 12 }}>Inject simulated external threats against the ARES cyber-physical firewall. These represent compromised external nodes, not ARES itself.</div>
      <div className="attack-grid">
        {ATTACKS.map((a) => (
          <button key={a.id} className="btn attack" disabled={busy !== undefined} onClick={() => void run(a)} title={a.hint}>
            {busy === a.id ? '…' : a.label}
          </button>
        ))}
      </div>
      {last && (
        <div className={`attack-result ${last.ok ? 'blocked' : 'leak'}`}>
          <b>{last.attack}</b> → {last.ok ? 'BLOCKED' : 'NOT BLOCKED'} · <span className="mono">{last.text}</span>
        </div>
      )}
      <div className="sec-counters mono small">
        <span>intents rejected <b>{sec.counters.rejected_intents}</b></span>
        <span>telemetry rejected <b>{sec.counters.rejected_telemetry}</b></span>
        <span>ACKs rejected <b>{sec.counters.rejected_acks}</b></span>
        <span>unauthenticated <b>{sec.counters.unauthenticated_requests}</b></span>
        <span>bridge NACKs <b>{sec.counters.bridge_nacks}</b></span>
        <span>expired cmds <b>{sec.counters.commands_expired}</b></span>
        <span className={sec.counters.engine_faults ? 'bad' : ''}>engine faults <b>{sec.counters.engine_faults}</b></span>
        <span className={sec.counters.safe_state_unconfirmed ? 'bad' : ''}>safe-state unconfirmed <b>{sec.counters.safe_state_unconfirmed}</b></span>
      </div>
      {demoKeys.length > 0 && (
        <div className="attack-result leak small">
          Demo secrets in use: {demoKeys.map((s) => s.name).join(', ')}. {snap.assetRuntimeMode === 'physical' ? 'Actuation stays disabled until real secrets are configured.' : 'Fine for the simulator; set real secrets before physical mode.'}
        </div>
      )}
      {sec.pending_safe_state && <div className="attack-result leak small">Safe state requested ({sec.pending_safe_state.reason}); awaiting physical confirmation.</div>}
      <div className="sec-events">
        {sec.events.length === 0 && <div className="empty">No security events yet. Run an attack above.</div>}
        {sec.events.map((e) => (
          <div key={e.audit_event_id ?? `${e.kind}-${e.t}`} className="sec-event">
            <span className="muted mono">{e.t.toFixed(1)}s</span>
            <span className={`st kind-${e.kind}`}>{e.kind}</span>
            <span className="mono small">{e.failed_check ? `[${e.failed_check}] ` : ''}</span>
            <span>{e.summary}</span>
            <span className="muted mono small">{e.audit_event_id} · actuator: {e.actuator_outcome}</span>
          </div>
        ))}
      </div>
      {sec.actuator_queue.length > 0 && (
        <div className="small muted mono" style={{ marginTop: 8 }}>
          actuator queue: {sec.actuator_queue.map((q) => `${q.command_id.slice(0, 18)} ${q.command} ${q.target_rpm} [${q.state}${q.reason ? ` ${q.reason}` : ''}]`).join(' · ')}
        </div>
      )}
    </div>
  );
}
