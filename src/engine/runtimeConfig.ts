export type RuntimeAssetMode = 'simulated' | 'physical';

function env(name: string, fallback: string) {
  const value = process.env[name]?.trim();
  return value || fallback;
}

export function getRuntimeConfig() {
  const requested = env('ASSET_MODE', 'simulated').toLowerCase();
  return {
    assetMode: requested === 'physical' ? ('physical' as const) : ('simulated' as const),
    assetId: env('ASSET_ID', 'MOTOR-01'),
    sourceId: env('EDGE_SOURCE_ID', 'arduino-edge-01'),
  };
}
