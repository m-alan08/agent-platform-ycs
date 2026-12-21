import { describe, expect, it } from 'vitest';
import { YcsApiError } from '@ycs/client';
import { failureLabel } from '../src/diagnostic';

describe('hook failure diagnostics', () => {
  it('reports only the bounded API category for a revoked agent credential', () => {
    const error = new YcsApiError(
      401,
      'unauthorized',
      'token ycs_a_SENSITIVE at https://private.example/v1',
    );
    expect(failureLabel(error, 'backend')).toBe(
      'stage=backend type=YcsApiError status=401 code=unauthorized',
    );
  });

  it('distinguishes a local connection failure without echoing the endpoint', () => {
    const error = new YcsApiError(0, 'network_error', 'cannot reach http://127.0.0.1:4317/v1');
    expect(failureLabel(error, 'backend')).toBe(
      'stage=backend type=YcsApiError status=0 code=network_error',
    );
  });

  it('does not print arbitrary error codes, messages or hook input', () => {
    const error = Object.assign(new Error('prompt=SECRET'), { code: 'SECRET_TOKEN' });
    expect(failureLabel(error, 'input')).toBe('stage=input type=Error');
    expect(failureLabel({ code: 'SECRET_TOKEN', prompt: 'SECRET' }, 'input')).toBe(
      'stage=input type=unknown',
    );
    expect(failureLabel(Object.assign(new Error('private path'), { code: 'ENOENT' }), 'git')).toBe(
      'stage=git type=Error code=ENOENT',
    );
  });
});
