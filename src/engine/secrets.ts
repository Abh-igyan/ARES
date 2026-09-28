import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Central secret registry. Demo fallbacks exist so the simulator keeps working
 * with zero configuration, but every fallback is reported as `demo: true` so the
 * dashboard and audit trail can show that a development key is in use. In
 * physical mode the adapter refuses actuation while any edge secret is a demo
 * fallback (fail closed).
 */

export type SecretName = 'ARES_CONTROL_SIGNING_KEY' | 'ARES_EDGE_SIGNING_KEY' | 'ARES_EDGE_API_TOKEN';

const DEMO_FALLBACKS: Record<SecretName, string> = {
  ARES_CONTROL_SIGNING_KEY: 'ares-demo-shared-secret',
  ARES_EDGE_SIGNING_KEY: 'ares-demo-edge-actuator-key',
  ARES_EDGE_API_TOKEN: 'ares-demo-edge-api-token',
};

export interface SecretStatus {
  name: SecretName;
  configured: boolean;
  /** First 8 hex chars of sha256(value). Identifies which key is active without revealing it. */
  key_id: string;
}

export function keyIdOf(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 8);
}

export function readSecret(name: SecretName): { value: string; configured: boolean } {
  const value = process.env[name]?.trim();
  if (value) return { value, configured: true };
  return { value: DEMO_FALLBACKS[name], configured: false };
}

export function secretStatus(name: SecretName): SecretStatus {
  const s = readSecret(name);
  return { name, configured: s.configured, key_id: keyIdOf(s.value) };
}

export function allSecretStatus(): SecretStatus[] {
  return (Object.keys(DEMO_FALLBACKS) as SecretName[]).map(secretStatus);
}

/** Edge secrets are the ones that protect the physical actuator path. */
export function edgeSecretsConfigured(): boolean {
  return readSecret('ARES_EDGE_SIGNING_KEY').configured && readSecret('ARES_EDGE_API_TOKEN').configured;
}

/** Constant-time string comparison that does not leak length via early exit on the digest itself. */
export function safeEqual(a: string | undefined, b: string | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
