import { YcsApiError } from '@ycs/client';

export type HookStage = 'input' | 'credential' | 'config' | 'git' | 'backend';

// Fixed labels only. Never copy an error message, server URL, credential or hook input to stderr.
const API_CODES = new Set([
  'network_error',
  'unauthorized',
  'forbidden',
  'forbidden_origin',
  'project_not_allowed',
  'not_found',
  'conflict',
  'validation_error',
  'rate_limited',
  'internal_error',
]);
const OS_CODES = new Set(['EACCES', 'ENOENT', 'ECONNREFUSED', 'ETIMEDOUT']);

/** A bounded, non-secret error category for a provider hook's stderr. */
export function failureLabel(error: unknown, stage: HookStage): string {
  const type = error instanceof Error ? error.name : 'unknown';
  const api = error instanceof YcsApiError ? error : undefined;
  const apiCode = api && API_CODES.has(api.code) ? ` code=${api.code}` : '';
  const status =
    api && Number.isInteger(api.status) && api.status >= 0 && api.status <= 599
      ? ` status=${api.status}`
      : '';
  const rawCode = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  const osCode =
    !api && typeof rawCode === 'string' && OS_CODES.has(rawCode) ? ` code=${rawCode}` : '';
  return `stage=${stage} type=${type}${status}${apiCode}${osCode}`;
}
