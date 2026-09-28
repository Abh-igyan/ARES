import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ASSET_ID } from './config';
import type { AuditEvent } from './types';

/**
 * FR-11 append-only audit store. In-memory ring for the dashboard plus optional
 * JSONL file on disk. Every event carries `prev_hash` and `hash` so any edit,
 * removal or reordering of an earlier record breaks the chain (tamper-evident,
 * not tamper-proof: an attacker with write access could rebuild the chain, which
 * is why the chain head is also reported in the live snapshot).
 */
export class AuditLog {
  private events: AuditEvent[] = [];
  private seq = 0;
  total = 0;
  private lastHash = 'GENESIS';
  fileWriteErrors = 0;
  readonly chainId: string;

  constructor(private wallStartMs: number, private filePath?: string) {
    // Distinct chain per engine instance so restarted engines never appear to continue the previous chain.
    this.chainId = createHash('sha256').update(`${wallStartMs}:${process.pid}:${Math.random()}`).digest('hex').slice(0, 12);
    this.lastHash = createHash('sha256').update(`GENESIS:${this.chainId}`).digest('hex');
    if (filePath) {
      try {
        mkdirSync(dirname(filePath), { recursive: true });
      } catch {
        this.filePath = undefined;
        this.fileWriteErrors += 1;
      }
    }
  }

  get head() {
    return this.lastHash;
  }

  static hashOf(ev: Omit<AuditEvent, 'hash'>): string {
    const canonical = JSON.stringify({
      event_id: ev.event_id,
      t: ev.t,
      timestamp: ev.timestamp,
      incident_id: ev.incident_id ?? null,
      asset_id: ev.asset_id,
      stage: ev.stage,
      summary: ev.summary,
      data: ev.data ?? null,
      prev_hash: ev.prev_hash,
      chain_id: ev.chain_id,
    });
    return createHash('sha256').update(canonical).digest('hex');
  }

  append(t: number, stage: string, summary: string, incident_id?: string, data?: unknown): AuditEvent {
    this.seq += 1;
    this.total += 1;
    const base = {
      event_id: `AUD-${String(this.seq).padStart(5, '0')}`,
      t: Math.round(t * 100) / 100,
      timestamp: new Date().toISOString(),
      sim_timestamp: new Date(this.wallStartMs + t * 1000).toISOString(),
      incident_id,
      asset_id: ASSET_ID,
      stage,
      summary,
      data,
      prev_hash: this.lastHash,
      chain_id: this.chainId,
    };
    const ev: AuditEvent = Object.freeze({ ...base, hash: AuditLog.hashOf(base) });
    this.lastHash = ev.hash;
    this.events.push(ev);
    if (this.events.length > 2000) this.events.shift();
    if (this.filePath) {
      try {
        appendFileSync(this.filePath, JSON.stringify(ev) + '\n');
      } catch {
        // disk failure must not stop the safety pipeline, but it must be visible
        this.fileWriteErrors += 1;
      }
    }
    return ev;
  }

  /** Recompute the chain over the in-memory ring. Returns the first broken event id, if any. */
  verifyChain(): { ok: boolean; checked: number; broken_at?: string } {
    let prev: string | undefined;
    for (const ev of this.events) {
      const { hash, ...rest } = ev;
      if (prev !== undefined && ev.prev_hash !== prev) return { ok: false, checked: this.events.length, broken_at: ev.event_id };
      if (AuditLog.hashOf(rest) !== hash) return { ok: false, checked: this.events.length, broken_at: ev.event_id };
      prev = hash;
    }
    return { ok: true, checked: this.events.length };
  }

  tail(n: number) {
    return this.events.slice(-n);
  }

  forIncident(id: string) {
    return this.events.filter((e) => e.incident_id === id);
  }
}
