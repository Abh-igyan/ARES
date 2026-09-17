import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ASSET_ID } from './config';
import type { AuditEvent } from './types';

/** FR-11 append-only audit store. In-memory ring for the dashboard plus optional JSONL file on disk. */
export class AuditLog {
  private events: AuditEvent[] = [];
  private seq = 0;
  total = 0;

  constructor(private wallStartMs: number, private filePath?: string) {
    if (filePath) {
      try {
        mkdirSync(dirname(filePath), { recursive: true });
      } catch {
        this.filePath = undefined;
      }
    }
  }

  append(t: number, stage: string, summary: string, incident_id?: string, data?: unknown): AuditEvent {
    this.seq += 1;
    this.total += 1;
    const ev: AuditEvent = Object.freeze({
      event_id: `AUD-${String(this.seq).padStart(5, '0')}`,
      t: Math.round(t * 100) / 100,
      timestamp: new Date(this.wallStartMs + t * 1000).toISOString(),
      incident_id,
      asset_id: ASSET_ID,
      stage,
      summary,
      data,
    });
    this.events.push(ev);
    if (this.events.length > 2000) this.events.shift();
    if (this.filePath) {
      try {
        appendFileSync(this.filePath, JSON.stringify(ev) + '\n');
      } catch {
        // disk failure must not stop the safety pipeline
      }
    }
    return ev;
  }

  tail(n: number) {
    return this.events.slice(-n);
  }

  forIncident(id: string) {
    return this.events.filter((e) => e.incident_id === id);
  }
}
