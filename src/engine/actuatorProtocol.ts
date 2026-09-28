import { createHmac } from 'node:crypto';
import { readSecret, safeEqual } from './secrets';

/**
 * Actuator wire protocol between ARES, the Python edge bridge and the Arduino.
 *
 * SET_RPM    bounded target inside 300-1800 rpm, subject to the 500 rpm step rule.
 * SAFE_STATE target 0: the only command allowed to leave the envelope, and only
 *            in the safe direction (stop). Minted only by the executor for
 *            ENTER_SAFE_MODE / STOP actions that passed policy.
 */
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
  /** HMAC by the edge bridge over the ACK fields. Proves the ACK came from the bridge, not a LAN client. */
  signature?: string;
}

function key() {
  return readSecret('ARES_EDGE_SIGNING_KEY').value;
}

export function canonicalActuatorCommand(command: Omit<ActuatorCommand, 'signature'>) {
  return `${command.protocol_version}|${command.command}|${command.command_id}|${command.asset_id}|${command.sequence}|${command.target_rpm}|${command.issued_at}|${command.expires_at}|${command.watchdog_ms}`;
}

export function signActuatorCommand(command: Omit<ActuatorCommand, 'signature'>) {
  return createHmac('sha256', key()).update(canonicalActuatorCommand(command)).digest('hex').slice(0, 32);
}

export function canonicalActuatorAck(ack: Omit<ActuatorAck, 'signature'>) {
  return `${ack.protocol_version}|${ack.type}|${ack.command_id}|${ack.asset_id}|${ack.sequence}|${ack.status}|${ack.target_rpm ?? ''}|${ack.timestamp}`;
}

export function signActuatorAck(ack: Omit<ActuatorAck, 'signature'>) {
  return createHmac('sha256', key()).update(canonicalActuatorAck(ack)).digest('hex').slice(0, 32);
}

export function verifyActuatorAck(ack: ActuatorAck): boolean {
  const { signature, ...rest } = ack;
  return safeEqual(signActuatorAck(rest), signature);
}
