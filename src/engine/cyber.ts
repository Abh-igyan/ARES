import { createHmac } from 'node:crypto';
import { ASSET_ID, AUTHORIZED_SOURCES, ENVELOPE, SIGNING_KEY } from './config';
import type { Command, TrustAssessment } from './types';

export function sign(c: Pick<Command, 'command_id' | 'target_rpm' | 'source' | 'sequence'>): string {
  return createHmac('sha256', SIGNING_KEY).update(`${c.command_id}|${c.target_rpm}|${c.source}|${c.sequence}`).digest('hex').slice(0, 16);
}

export interface Tamper {
  target_rpm: number;
  source: string;
}

/**
 * Deterministic cyber-event simulator (PRD 10.4). No real network attack:
 * the "MITM" is a function that rewrites a command in transit without the signing key.
 */
export class CommandChannel {
  journal = new Map<string, { target_rpm: number; source: string }>();
  private seq = 500;
  private lastSeenSeq = 0;
  private counter = 0;

  issue(target_rpm: number, source: string, t: number, tamper?: Tamper): { sent: Command; received: Command } {
    this.seq += 1;
    this.counter += 1;
    const command_id = `CMD-${String(this.counter).padStart(3, '0')}`;
    const base = {
      command_id,
      asset_id: ASSET_ID,
      target_rpm,
      source,
      channel: source === 'local_hmi' ? ('local' as const) : ('remote' as const),
      sequence: this.seq,
      t,
    };
    const sent: Command = { ...base, signature: sign(base) };
    // Operator console journals every issued command out-of-band.
    this.journal.set(command_id, { target_rpm, source });
    if (!tamper) return { sent, received: sent };
    // Attacker rewrites payload in transit; cannot re-sign without the key.
    const received: Command = { ...sent, target_rpm: tamper.target_rpm, source: tamper.source, channel: 'remote' };
    return { sent, received };
  }

  assess(cmd: Command, nowT: number, remoteIsolated: boolean): TrustAssessment {
    const checks: TrustAssessment['checks'] = [];
    const journaled = this.journal.get(cmd.command_id);

    checks.push({
      name: 'source_identity',
      passed: AUTHORIZED_SOURCES.includes(cmd.source),
      detail: AUTHORIZED_SOURCES.includes(cmd.source) ? `source ${cmd.source} is authorized` : `source "${cmd.source}" is not an authorized command source`,
    });
    const sigOk = sign(cmd) === cmd.signature;
    checks.push({
      name: 'message_integrity',
      passed: sigOk,
      detail: sigOk ? 'HMAC signature valid' : 'HMAC signature does not match payload (modified in transit)',
    });
    const journalOk = !!journaled && journaled.target_rpm === cmd.target_rpm && journaled.source === cmd.source;
    checks.push({
      name: 'provenance_journal',
      passed: journalOk,
      detail: journaled
        ? journalOk
          ? 'matches operator console journal'
          : `operator console journaled ${journaled.target_rpm} rpm from ${journaled.source}, received ${cmd.target_rpm} rpm from ${cmd.source}`
        : 'command id not found in operator journal',
    });
    const seqOk = cmd.sequence > this.lastSeenSeq;
    checks.push({ name: 'sequence', passed: seqOk, detail: seqOk ? `sequence ${cmd.sequence} is fresh` : `sequence ${cmd.sequence} replayed` });
    const fresh = nowT - cmd.t <= 2;
    checks.push({ name: 'timestamp_freshness', passed: fresh, detail: fresh ? 'timestamp fresh' : `command is ${(nowT - cmd.t).toFixed(1)} s old` });
    const remoteOk = !(remoteIsolated && cmd.channel === 'remote');
    checks.push({ name: 'remote_access', passed: remoteOk, detail: remoteOk ? 'channel permitted' : 'remote control is isolated' });

    const inEnvelope = cmd.target_rpm >= ENVELOPE.rpm_min && cmd.target_rpm <= ENVELOPE.rpm_max;
    const priority = ['message_integrity', 'provenance_journal', 'source_identity', 'sequence', 'timestamp_freshness', 'remote_access'];
    checks.sort((a, b) => priority.indexOf(a.name) - priority.indexOf(b.name));
    const flags = checks.filter((c) => !c.passed).map((c) => c.detail);
    if (!inEnvelope) flags.push(`requested ${cmd.target_rpm} rpm is outside operating envelope ${ENVELOPE.rpm_min}-${ENVELOPE.rpm_max}`);
    if (seqOk) this.lastSeenSeq = cmd.sequence;

    const passed = checks.filter((c) => c.passed).length;
    return {
      trusted: checks.every((c) => c.passed),
      score: Math.round((passed / checks.length) * 100) / 100,
      flags,
      checks,
    };
  }
}
