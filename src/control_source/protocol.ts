import { createHmac } from 'node:crypto';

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
}

const signingKey = () => process.env.ARES_CONTROL_SIGNING_KEY?.trim() || 'ares-demo-shared-secret';

export function signControlIntent(intent: Omit<ControlIntent, 'signature'>): string {
  return createHmac('sha256', signingKey())
    .update(`${intent.intent_id}|${intent.asset_id}|${intent.intent_type}|${intent.target_rpm}|${intent.source}|${intent.sequence}|${intent.timestamp}`)
    .digest('hex')
    .slice(0, 16);
}

export function createSignedControlIntent(input: Omit<ControlIntent, 'signature'>): ControlIntent {
  return { ...input, signature: signControlIntent(input) };
}
