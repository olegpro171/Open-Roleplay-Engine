export function providerBaseUrl(endpoint: string): string {
  return endpoint.replace(/\/+$/, '');
}

export type ProviderResource = 'models' | 'chat/completions';

export function providerUrl(endpoint: string, resource: ProviderResource): string {
  return `${providerBaseUrl(endpoint)}/${resource}`;
}
