import { z } from 'zod';
import { ENVELOPE } from './config';
import type { Telemetry } from './types';

const TelemetrySchema = z.object({
  event_id: z.string().min(1),
  asset_id: z.string().min(1),
  timestamp: z.string().min(1),
  t: z.number().finite(),
  sequence_number: z.number().int(),
  rpm: z.number().finite().min(0).max(10000),
  temperature: z.number().finite().min(-50).max(300).nullable(),
  vibration: z.number().finite().min(0).max(50).nullable(),
  current: z.number().finite().min(0).max(100).nullable(),
  load: z.number().finite().min(0).max(2).nullable(),
  operating_mode: z.enum(['AUTO', 'LOCAL', 'SAFE_MODE']),
  source_id: z.string().min(1),
  data_quality: z.enum(['valid', 'suspect', 'invalid']),
  telemetry_profile: z.enum(['simulated_motor', 'arduino_ir_sw420']).default('simulated_motor'),
  rpm_pulses: z.number().int().nonnegative().optional(),
  vibration_events_per_sec: z.number().finite().nonnegative().optional(),
  unavailable_measurements: z.array(z.enum(['temperature', 'vibration', 'current', 'load'])).optional(),
});

export type IngestResult =
  | { ok: true; telemetry: Telemetry; warnings: string[] }
  | { ok: false; reason: string };

/** FR-01: validate schema, sequence and freshness. Never throws. */
export class Ingestor {
  private lastSeq = -Infinity;
  private lastT = -Infinity;
  rejected = 0;
  accepted = 0;

  ingest(raw: unknown, nowT: number): IngestResult {
    try {
      const parsed = TelemetrySchema.safeParse(raw);
      if (!parsed.success) {
        this.rejected++;
        const issue = parsed.error.issues[0];
        return { ok: false, reason: `schema: ${issue.path.join('.') || 'root'} ${issue.message}` };
      }
      const tel = parsed.data as Telemetry;
      const warnings: string[] = [];
      if (tel.sequence_number <= this.lastSeq) {
        this.rejected++;
        return { ok: false, reason: `replayed or out-of-order sequence ${tel.sequence_number} <= ${this.lastSeq}` };
      }
      if (nowT - tel.t > ENVELOPE.stale_telemetry_s) {
        this.rejected++;
        return { ok: false, reason: `stale telemetry (${(nowT - tel.t).toFixed(2)} s old)` };
      }
      this.lastSeq = tel.sequence_number;
      this.lastT = tel.t;
      this.accepted++;
      return { ok: true, telemetry: tel, warnings };
    } catch (err) {
      this.rejected++;
      return { ok: false, reason: `ingest error: ${(err as Error).message}` };
    }
  }

  lastAcceptedT() {
    return this.lastT;
  }
}
