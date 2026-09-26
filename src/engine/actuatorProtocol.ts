import { createHmac } from 'node:crypto';

export interface ActuatorCommand {
  protocol_version: 1;
  command: 'SET_RPM' | 'SAFE_STATE';
  command_id: string;
  asset_id: string;
  sequence: number;
  target_rpm: number;
  issued_at: string;
  expires_at: string;
  watchdog_ms: number;
  signature: string;
}

export interface ActuatorAck {
  protocol_version: 1;
  type: 'ACK' | 'NACK';
  command_id: string;
  asset_id: string;
  sequence: number;
  status: 'ACCEPTED' | 'REJECTED';
  target_rpm?: number;
  pwm?: number;
  reason?: string;
  timestamp: string;
}

function key() {
  return process.env.ARES_EDGE_SIGNING_KEY?.trim() || 'ares-demo-edge-actuator-key';
}

export function signActuatorCommand(command: Omit<ActuatorCommand, 'signature'>) {
  return createHmac('sha256', key())
    .update(`${command.protocol_version}|${command.command}|${command.command_id}|${command.asset_id}|${command.sequence}|${command.target_rpm}|${command.issued_at}|${command.expires_at}|${command.watchdog_ms}`)
    .digest('hex')
    .slice(0, 32);
}
