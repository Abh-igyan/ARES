import { ACTION_ALLOWLIST, ACTUATING, ENVELOPE } from './config';
import { isAuthorized } from './policy';
import type { SimulatedMotor } from './simulator';
import type { CommandRecord } from './types';

export interface ExecutionResult {
  status: 'EXECUTED' | 'FAILED';
  detail: string;
}

/** FR-09 controlled execution gateway. Accepts only policy-minted grants; applies bounded commands to the simulated asset. */
export class Executor {
  private done = new Set<string>();
  actuationTimes: number[] = [];
  log: { t: number; action_id: string; action_type: string; status: string; detail: string }[] = [];

  constructor(private asset: SimulatedMotor) {}

  execute(grant: unknown, t: number, command?: CommandRecord): ExecutionResult {
    const res = this.run(grant, t, command);
    const a = isAuthorized(grant) ? grant.action : undefined;
    this.log.push({ t, action_id: a?.action_id ?? 'unknown', action_type: a?.action_type ?? 'unknown', ...res });
    return res;
  }

  private run(grant: unknown, t: number, command?: CommandRecord): ExecutionResult {
    if (!isAuthorized(grant)) return { status: 'FAILED', detail: 'Rejected: no valid execution grant from the policy engine' };
    const a = grant.action;
    if (!ACTION_ALLOWLIST.includes(a.action_type)) return { status: 'FAILED', detail: `Action ${a.action_type} not on allowlist` };
    if (t > a.expires_at) return { status: 'FAILED', detail: `Action expired at t=${a.expires_at.toFixed(1)} s` };
    const key = `${a.incident_id}|${a.action_type}|${JSON.stringify(a.parameters)}`;
    if (this.done.has(key)) return { status: 'FAILED', detail: 'Duplicate execution prevented' };

    const target = a.parameters.target_rpm;
    if (['REDUCE_RPM', 'CLAMP_RPM', 'APPLY_COMMAND'].includes(a.action_type)) {
      if (target === undefined || !Number.isFinite(target) || target < ENVELOPE.rpm_min || target > ENVELOPE.rpm_max) {
        return { status: 'FAILED', detail: `Parameter out of bounds: target_rpm=${target}` };
      }
    }

    this.done.add(key);
    if (ACTUATING.includes(a.action_type)) this.actuationTimes.push(t);

    switch (a.action_type) {
      case 'REDUCE_RPM':
      case 'CLAMP_RPM':
      case 'APPLY_COMMAND':
        this.asset.setSetpoint(target!);
        if (command) {
          command.status = a.action_type === 'CLAMP_RPM' ? 'CLAMPED' : 'APPLIED';
          command.applied_rpm = target;
        }
        return { status: 'EXECUTED', detail: `Setpoint -> ${target} rpm` };
      case 'ENTER_SAFE_MODE':
        this.asset.setSetpoint(ENVELOPE.rpm_min);
        this.asset.mode = 'SAFE_MODE';
        this.asset.remoteIsolated = true;
        return { status: 'EXECUTED', detail: `Safe mode: setpoint ${ENVELOPE.rpm_min} rpm, remote control isolated` };
      case 'STOP_SIMULATED_ASSET':
        this.asset.setSetpoint(0);
        return { status: 'EXECUTED', detail: 'Asset stopped' };
      case 'REJECT_COMMAND':
        if (command) command.status = 'REJECTED';
        return { status: 'EXECUTED', detail: `Command ${a.parameters.command_id} discarded before reaching actuator` };
      case 'ISOLATE_REMOTE_CONTROL':
        this.asset.remoteIsolated = true;
        return { status: 'EXECUTED', detail: 'Remote control channel isolated; local HMI only' };
      case 'SWITCH_TO_LOCAL_MODE':
        this.asset.remoteIsolated = true;
        this.asset.mode = 'LOCAL';
        return { status: 'EXECUTED', detail: 'Switched to local mode' };
      case 'ESCALATE':
      case 'REQUEST_OPERATOR_APPROVAL':
        return { status: 'EXECUTED', detail: 'Escalation notice sent to operator, maintenance and OT security' };
      case 'MONITOR':
        return { status: 'EXECUTED', detail: 'Monitoring continues' };
    }
  }
}
