import { ASSET_ID, AUTHORIZED_SOURCES, ENVELOPE } from './config';
import { safeEqual } from './secrets';
import type { Command, TrustAssessment } from './types';
import { signControlIntent, type ControlIntent } from '../control_source/protocol';

/**
 * Every command in ARES is signed with the control-intent canonical form. The
 * legacy short-form signature was removed so there is exactly one signing path.
 */
export function sign(c: Pick<Command, 'command_id' | 'asset_id' | 'target_rpm' | 'source' | 'sequence' | 'channel'> & Partial<Pick<Command, 'timestamp' | 'intent_type'>>): string {
  return signControlIntent({
    intent_id: c.command_id,
    asset_id: c.asset_id,
    intent_type: c.intent_type ?? 'SET_RPM',
    target_rpm: c.target_rpm,
    source: c.source,
    channel: c.channel,
    sequence: c.sequence,
    timestamp: c.timestamp ?? '',
  });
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
  private lastSeenSeq = new Map<string, number>();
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
      timestamp: new Date().toISOString(),
      intent_type: 'SET_RPM' as const,
    };
    const sent: Command = { ...base, signature: sign(base) };
    // Operator console journals every issued command out-of-band.
    this.journal.set(command_id, { target_rpm, source });
    if (!tamper) return { sent, received: sent };
    // Attacker rewrites payload in transit; cannot re-sign without the key.
    const received: Command = { ...sent, target_rpm: tamper.target_rpm, source: tamper.source, channel: 'remote' };
    return { sent, received };
  }

  acceptExternal(intent: ControlIntent, nowT: number, remoteIsolated: boolean): { command: Command; trust: TrustAssessment } {
    const command: Command = {
      command_id: intent.intent_id,
      asset_id: intent.asset_id,
      target_rpm: intent.target_rpm,
      source: intent.source,
      channel: intent.channel,
      signature: intent.signature,
      sequence: intent.sequence,
      t: nowT,
      timestamp: intent.timestamp,
      intent_type: intent.intent_type,
      key_id: intent.key_id,
    };
    return { command, trust: this.assess(command, nowT, remoteIsolated, true) };
  }

  assess(cmd: Command, nowT: number, remoteIsolated: boolean, external = false): TrustAssessment {
    const checks: TrustAssessment['checks'] = [];
    const journaled = this.journal.get(cmd.command_id);

    const sourceOk = AUTHORIZED_SOURCES.includes(cmd.source);
    checks.push({
      name: 'source_identity',
      passed: sourceOk,
      detail: sourceOk ? `source ${cmd.source} is authorized` : `source "${String(cmd.source).slice(0, 40)}" is not an authorized command source`,
    });
    const assetOk = cmd.asset_id === ASSET_ID;
    checks.push({
      name: 'asset_identity',
      passed: assetOk,
      detail: assetOk ? `asset ${ASSET_ID} matches` : `intent targets ${String(cmd.asset_id).slice(0, 40)}, expected ${ASSET_ID}`,
    });
    const sigOk = safeEqual(sign(cmd), cmd.signature);
    checks.push({
      name: 'message_integrity',
      passed: sigOk,
      detail: sigOk ? 'HMAC signature valid (covers target, source, channel, sequence, timestamp)' : 'HMAC signature does not match payload (modified in transit or unknown key)',
    });
    const journalOk = external
      ? !!cmd.timestamp && !!cmd.intent_type && sigOk
      : !!journaled && journaled.target_rpm === cmd.target_rpm && journaled.source === cmd.source;
    checks.push({
      name: 'provenance_journal',
      passed: journalOk,
      detail: external
        ? journalOk
          ? 'external control-source attestation is valid'
          : 'external control-source attestation is missing or invalid'
        : journaled
        ? journalOk
          ? 'matches operator console journal'
          : `operator console journaled ${journaled.target_rpm} rpm from ${journaled.source}, received ${cmd.target_rpm} rpm from ${cmd.source}`
        : 'command id not found in operator journal',
    });
    const lastSeen = this.lastSeenSeq.get(cmd.source) ?? 0;
    const seqOk = Number.isFinite(cmd.sequence) && cmd.sequence > lastSeen;
    checks.push({ name: 'sequence', passed: seqOk, detail: seqOk ? `sequence ${cmd.sequence} is fresh` : `sequence ${cmd.sequence} replayed (last accepted ${lastSeen})` });
    const ageS = cmd.timestamp ? (Date.now() - Date.parse(cmd.timestamp)) / 1000 : nowT - cmd.t;
    const fresh = Number.isFinite(ageS) && ageS >= -2 && ageS <= 2;
    checks.push({ name: 'timestamp_freshness', passed: fresh, detail: fresh ? 'timestamp fresh' : `command is ${Number.isFinite(ageS) ? ageS.toFixed(1) : '?'} s old` });
    const remoteOk = !(remoteIsolated && cmd.channel === 'remote');
    checks.push({ name: 'remote_access', passed: remoteOk, detail: remoteOk ? 'channel permitted' : 'remote control is isolated' });

    const inEnvelope = cmd.target_rpm >= ENVELOPE.rpm_min && cmd.target_rpm <= ENVELOPE.rpm_max;
    checks.push({ name: 'operating_envelope', passed: inEnvelope, detail: inEnvelope ? 'requested rpm is inside operating envelope' : `requested ${cmd.target_rpm} rpm is outside operating envelope ${ENVELOPE.rpm_min}-${ENVELOPE.rpm_max}` });
    const priority = ['message_integrity', 'provenance_journal', 'source_identity', 'asset_identity', 'sequence', 'timestamp_freshness', 'operating_envelope', 'remote_access'];
    checks.sort((a, b) => priority.indexOf(a.name) - priority.indexOf(b.name));
    const flags = checks.filter((c) => !c.passed).map((c) => c.detail);
    // Anti-replay state advances only for authenticated, fresh messages. An
    // unauthenticated packet with a huge sequence must not lock out the real source.
    if (seqOk && sigOk && sourceOk && assetOk && fresh) this.lastSeenSeq.set(cmd.source, cmd.sequence);

    const passed = checks.filter((c) => c.passed).length;
    return {
      trusted: checks.every((c) => c.passed),
      score: Math.round((passed / checks.length) * 100) / 100,
      flags,
      checks,
    };
  }
}
