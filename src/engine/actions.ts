import { ACTION_RISK, ASSET_ID, ENVELOPE, POLICY } from './config';
import type { LearningMemory } from './learning';
import type { DigitalTwin, TwinContext } from './twin';
import type { ActionType, CandidateAction, CommandRecord, Diagnosis } from './types';
import type { IdGen } from './util';

export interface CandidateContext {
  incidentId: string;
  diagnosis: Diagnosis;
  command?: CommandRecord;
  twin: DigitalTwin;
  twinCtx: TwinContext;
  ids: IdGen;
  t: number;
  learning: LearningMemory;
}

/**
 * Calculate a physical recovery target without violating the normal command
 * step bound. A recovery may reduce speed by at most one bounded step; a
 * later fault observation can request the next reduction if needed.
 */
export function physicalRecoveryTarget(currentRpm: number): number {
  const current = Number.isFinite(currentRpm) ? currentRpm : ENVELOPE.rpm_max;
  const floor = Math.max(ENVELOPE.rpm_min, ENVELOPE.physical_recovery_min_rpm);
  const factor = Number.isFinite(ENVELOPE.physical_recovery_factor) && ENVELOPE.physical_recovery_factor > 0 && ENVELOPE.physical_recovery_factor < 1 ? ENVELOPE.physical_recovery_factor : 0.6;
  const factorTarget = Math.max(floor, Math.round((current * factor) / 100) * 100);
  const target = Math.max(floor, current - ENVELOPE.rpm_step_max, factorTarget);
  // A recovery target is never allowed above the envelope, even if telemetry claims an over-envelope speed.
  return Math.min(target, ENVELOPE.rpm_max);
}

/** FR-06: candidates come only from a bounded vocabulary with typed parameters. Never free text. */
export function generateCandidates(ctx: CandidateContext): CandidateAction[] {
  const { diagnosis, command, twin, twinCtx } = ctx;
  const out: CandidateAction[] = [];
  const make = (type: ActionType, parameters: CandidateAction['parameters'], expected_effect: string, reason: string, source: CandidateAction['source']) =>
    out.push({
      action_id: ctx.ids.next('ACT'),
      action_type: type,
      asset_id: ASSET_ID,
      incident_id: ctx.incidentId,
      parameters,
      expected_effect,
      risk_level: ACTION_RISK[type],
      expires_at: ctx.t + POLICY.action_ttl_s,
      source,
      reason,
    });

  switch (diagnosis.classification) {
    case 'COMMAND_TAMPERING':
    case 'UNAUTHORIZED_COMMAND':
    case 'COMBINED_PHYSICAL_CYBER_EVENT': {
      const c = command!.command;
      make('APPLY_COMMAND', { target_rpm: c.target_rpm, command_id: c.command_id }, `speed changes to ${c.target_rpm} rpm`, 'Requested command under evaluation', 'operator');
      make('REJECT_COMMAND', { command_id: c.command_id }, 'command is discarded; asset keeps current speed', 'Command failed trust checks', 'cyber_response');
      make('ISOLATE_REMOTE_CONTROL', {}, 'remote channel blocked; only local HMI accepted', 'Command channel appears compromised', 'cyber_response');
      if (diagnosis.classification === 'COMBINED_PHYSICAL_CYBER_EVENT') {
        const rpm = twin.searchSafeRpm(twinCtx, twinCtx.setpoint, 'vibration');
        if (rpm) make('REDUCE_RPM', { target_rpm: rpm }, `vibration drops below ${ENVELOPE.vib_target} mm/s`, 'Concurrent mechanical anomaly', 'twin_search');
      }
      break;
    }
    case 'UNSAFE_SETPOINT_REQUEST': {
      const c = command!.command;
      make('APPLY_COMMAND', { target_rpm: c.target_rpm, command_id: c.command_id }, `speed changes to ${c.target_rpm} rpm`, 'Authorized operator request', 'operator');
      const safe = twin.searchSafeRpm(twinCtx, c.target_rpm, 'thermal');
      if (safe)
        make(
          'CLAMP_RPM',
          { target_rpm: safe, command_id: c.command_id },
          `speed limited to ${safe} rpm, the highest speed the twin predicts is thermally safe`,
          'Honour operator intent within the thermal envelope',
          'twin_search',
        );
      break;
    }
    case 'MECHANICAL_ANOMALY': {
      const physical = twinCtx.telemetry?.telemetry_profile === 'arduino_ir_sw420';
      const rpm = physical
        ? physicalRecoveryTarget(twinCtx.setpoint)
        : twin.searchSafeRpm(twinCtx, twinCtx.setpoint - 100, 'vibration');
      const learned = ctx.learning.best(diagnosis.classification);
      if (rpm) {
        make(
          'REDUCE_RPM',
          { target_rpm: rpm },
          physical ? `qualitative vibration events reduce while speed falls to ${rpm} rpm` : `vibration falls below ${ENVELOPE.vib_target} mm/s while the asset keeps running`,
          learned?.action_type === 'REDUCE_RPM'
            ? `Reduce mechanical load. Learned: REDUCE_RPM stabilized this fault ${learned.successes}x before`
            : 'Reduce mechanical load while maintaining operation',
          learned?.action_type === 'REDUCE_RPM' ? 'learned_memory' : 'twin_search',
        );
      } else {
        make('ENTER_SAFE_MODE', {}, `speed drops to ${ENVELOPE.rpm_min} rpm`, 'No reduced speed satisfies vibration target', 'rule_engine');
      }
      break;
    }
    case 'SENSOR_ANOMALY': {
      const rpm = Math.max(ENVELOPE.rpm_min, Math.floor((twinCtx.setpoint * 0.7) / 100) * 100);
      make('REDUCE_RPM', { target_rpm: rpm }, 'conservative speed cut to limit hidden mechanical stress', 'True mechanical state unknown; precautionary', 'rule_engine');
      make('ESCALATE', {}, 'maintenance and security teams notified to inspect vibration sensor', 'Sensor integrity cannot be confirmed automatically', 'rule_engine');
      break;
    }
    case 'THERMAL_ANOMALY': {
      const rpm = twin.searchSafeRpm(twinCtx, twinCtx.setpoint - 200, 'thermal');
      if (rpm) make('REDUCE_RPM', { target_rpm: rpm }, 'temperature trends back under limit', 'Reduce thermal load', 'twin_search');
      make('ESCALATE', {}, 'operator notified', 'Thermal cause not confirmed', 'rule_engine');
      break;
    }
    default:
      make('MONITOR', {}, 'continue observing', 'Insufficient evidence to act', 'rule_engine');
      make('ESCALATE', {}, 'operator notified', 'Unknown anomaly', 'rule_engine');
  }
  return out;
}
