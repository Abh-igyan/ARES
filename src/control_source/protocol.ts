import { createHmac } from 'node:crypto';
import { readSecret, keyIdOf } from '../engine/secrets';

export type ControlIntentType = 'SET_RPM';

export interface ControlIntent {
  intent_id: string;
  asset_id: string;
  intent_type: ControlIntentType;
  target_rpm: number;
  source: string;
  channel: 'remote' | 'local';
  sequence: number;
  timestamp: string;
  signature: string;
  /** Identifies the signing key (sha256 prefix). Lets ARES report which key a source used without revealing it. */
  key_id?: string;
}

const signingKey = () => readSecret('ARES_CONTROL_SIGNING_KEY').value;

/**
 * Canonical form covers every field that influences a decision, including
 * `channel` (remote isolation depends on it). Fields are length-prefixed so a
 * `|` inside a string cannot create an ambiguous canonical string.
 */
export function canonicalControlIntent(intent: Omit<ControlIntent, 'signature' | 'key_id'>): string {
  const parts = [intent.intent_id, intent.asset_id, intent.intent_type, String(intent.target_rpm), intent.source, intent.channel, String(intent.sequence), intent.timestamp];
  return parts.map((p) => `${Buffer.byteLength(String(p), 'utf8')}:${p}`).join('|');
}

export function signControlIntent(intent: Omit<ControlIntent, 'signature' | 'key_id'>): string {
  return createHmac('sha256', signingKey()).update(canonicalControlIntent(intent)).digest('hex');
}

export function controlKeyId(): string {
  return keyIdOf(signingKey());
}

export function createSignedControlIntent(input: Omit<ControlIntent, 'signature' | 'key_id'>): ControlIntent {
  return { ...input, signature: signControlIntent(input), key_id: controlKeyId() };
}
