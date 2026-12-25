import { describe, expect, it } from 'vitest';
import {
  pathsProblem,
  serverUrlProblem,
  slugProblem,
  tidySlug,
  splitPaths,
  tidyHandle,
  tidyRepository,
  tidyServerUrl,
} from '../src/lib/tidy';

describe('server URL', () => {
  it.each([
    ['ycs.example.com', 'https://ycs.example.com/v1'],
    ['  ycs.example.com/  ', 'https://ycs.example.com/v1'],
    ['ycs .example.com/v1/', 'https://ycs.example.com/v1'],
    ['https://ycs.example.com', 'https://ycs.example.com/v1'],
    ['HTTPS://ycs.example.com/V1', 'https://ycs.example.com/v1'],
    ['ycs.example.com/team', 'https://ycs.example.com/team/v1'],
    ['localhost:4317', 'http://localhost:4317/v1'],
    ['127.0.0.1:4317/v1', 'http://127.0.0.1:4317/v1'],
  ])('%s', (typed, tidy) => expect(tidyServerUrl(typed)).toBe(tidy));

  it('does not join two words into a host', () => {
    expect(tidyServerUrl('ycs example.com')).toContain(' ');
    expect(serverUrlProblem(tidyServerUrl('ycs example.com'))).toBe('Remove the space');
  });

  it('never changes https to http, nor http to https', () => {
    expect(tidyServerUrl('http://ycs.example.com')).toBe('http://ycs.example.com/v1');
    expect(serverUrlProblem('http://ycs.example.com/v1')).toMatch(/https/);
    expect(tidyServerUrl('https://localhost:4317')).toBe('https://localhost:4317/v1');
  });

  it.each(['localhost.evil.example', '127.0.0.1.evil.example'])(
    'does not take %s for this computer',
    (host) => expect(tidyServerUrl(host)).toBe(`https://${host}/v1`),
  );

  it('refuses what would send the key somewhere it does not look like', () => {
    expect(serverUrlProblem(tidyServerUrl('https://good.example@evil.example'))).toMatch(/@/);
    expect(serverUrlProblem(tidyServerUrl('ftp://x.example'))).not.toBeNull();
    expect(serverUrlProblem('')).not.toBeNull();
    expect(serverUrlProblem('https://ycs.example.com/v1')).toBeNull();
  });
});

describe('handle', () => {
  it('drops @ and capitals', () => expect(tidyHandle('  @Sam ')).toBe('sam'));
});

describe('repository', () => {
  it.each([
    ['https://github.com/acme/shop-web', 'acme/shop-web'],
    ['github.com/acme/shop-web.git', 'acme/shop-web'],
    ['git@github.com:acme/shop-web.git', 'acme/shop-web'],
    ['https://github.com/acme/shop-web/tree/main', 'acme/shop-web'],
    [' acme/shop-web ', 'acme/shop-web'],
    ['shop-web', 'shop-web'],
    ['https://gitlab.com/acme/shop-web', 'https://gitlab.com/acme/shop-web'],
    ['https://github.com.evil.example/a/b', 'https://github.com.evil.example/a/b'],
  ])('%s', (typed, tidy) => expect(tidyRepository(typed)).toBe(tidy));
});

describe('paths', () => {
  it('splits on commas, spaces and lines, once each', () => {
    expect(splitPaths(' src/a.ts, test/\n./src/a.ts  lib/b.ts,')).toEqual([
      'src/a.ts',
      'test/',
      'lib/b.ts',
    ]);
  });
});

describe('what is said under a field', () => {
  it('names the problem of a handle or short name', () => {
    expect(slugProblem('s')).toBe('At least 2 characters');
    expect(slugProblem('sam smith')).toBe('Letters, numbers and dashes only');
    expect(slugProblem('sam-2')).toBeNull();
    expect(tidySlug(' Web Shop ')).toBe('web-shop');
  });

  it('refuses paths outside the repository', () => {
    expect(pathsProblem('  ')).toBe('Name a file or a folder');
    expect(pathsProblem('src/, ../secrets')).toBe('../secrets is outside the repository');
    expect(pathsProblem('/etc/passwd')).toMatch(/outside/);
    expect(pathsProblem('src/ test/')).toBeNull();
  });
});
