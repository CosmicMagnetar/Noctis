export interface ProviderTarget {
  id: string;
  label: string;
}

export interface ProviderSwitchRequest {
  from: ProviderTarget;
  to: ProviderTarget;
  signal?: AbortSignal;
}

export type ApproveProviderSwitch = (request: ProviderSwitchRequest) => Promise<boolean>;

export function providerId(target: ProviderTarget): string {
  const id = target.id.split(':')[0]!;
  return id === 'grok' ? 'xai' : id;
}
