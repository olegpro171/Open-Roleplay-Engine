import { message } from '../shared/localization.js';
import type { ResponseDetails } from '../shared/request-response.js';

type ProviderCode = ResponseDetails['providerCode'];

// An error event in an otherwise successful HTTP response has no error
// status. Never attribute HTTP 200 to the failure or print provider text.
function httpSuffix(status?: number) {
  const http = status && status >= 400 ? ` (HTTP ${status})` : '';
  return { http };
}

export function compatibleFault(code: ProviderCode, status?: number) {
  const params = httpSuffix(status);
  switch (code) {
    case 'insufficient_quota': return message('provider.quota', params);
    case 'rate_limit_exceeded': return message('provider.rate_limit', params);
    case 'context_length_exceeded': return message('provider.context_length', params);
    case 'model_not_found': return message('provider.model_not_found', params);
    case 'unsupported_parameter': return message('provider.unsupported_parameter', params);
    case 'invalid_value':
    case 'unsupported_value': return message('provider.invalid_value', params);
    case 'overloaded_error': return message('provider.overloaded', params);
    case 'server_error': return message('provider.internal_error', params);
    case 'service_unavailable': return message('provider.unavailable', params);
    case 'content_policy_violation': return message('provider.content_policy', params);
    case 'invalid_api_key': return message('provider.invalid_key', params);
    case 'authentication_error': return message('provider.authentication', params);
    case 'permission_denied': return message('provider.permission', params);
  }
}

export function httpFailureMessage(status: number, hasApiKey: boolean, action: 'models' | 'generation', code: ProviderCode) {
  if (status === 401) {
    if (action === 'models') {
      return message(hasApiKey ? 'errors.provider_models_key_rejected' : 'errors.provider_models_key_required');
    }
    return message(hasApiKey ? 'errors.provider_generation_key_rejected' : 'errors.provider_generation_key_required');
  }
  if (status === 403) {
    return message(action === 'models' ? 'errors.provider_models_forbidden' : 'errors.provider_generation_forbidden');
  }
  const specific = compatibleFault(code, status);
  if (specific) return specific;
  if (status === 404 && action === 'models') return message('provider.models_missing', { status });
  switch (status) {
    case 408: return message('provider.request_timeout', { status });
    case 429: return message('errors.provider_rate_limit');
    case 500: return message('provider.internal_error', httpSuffix(status));
    case 502: return message('provider.bad_gateway', { status });
    case 503: return message('provider.unavailable', httpSuffix(status));
    case 504: return message('provider.gateway_timeout', { status });
  }
  if (status >= 500) return message('errors.provider_service_failure', { status });
  return message(action === 'models' ? 'errors.provider_models_http_failure' : 'errors.provider_generation_http_failure', { status });
}

// Node fetch wraps network errors in a TypeError. Inspect only known codes,
// never the exception message, host, URL, certificate or response body.
export function networkFailure(error: unknown) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  if (!(cause instanceof Error) || !('code' in cause)) return;
  switch (cause.code) {
    case 'EAI_AGAIN':
    case 'ENOTFOUND': return message('provider.dns');
    case 'ECONNREFUSED': return message('provider.refused');
    case 'ECONNRESET': return message('provider.reset');
    case 'ETIMEDOUT':
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT': return message('diagnostics.provider_timeout');
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
    case 'ERR_SSL_WRONG_VERSION_NUMBER':
    case 'CERT_HAS_EXPIRED':
    case 'CERT_NOT_YET_VALID':
    case 'CERT_REVOKED':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE': return message('provider.tls');
  }
}
