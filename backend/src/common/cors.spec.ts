import { buildCorsOriginMatcher } from './cors.js';

describe('buildCorsOriginMatcher', () => {
  it('includes local dev origins when not in production', () => {
    const origins = buildCorsOriginMatcher(undefined, false);
    expect(origins).toContain('http://localhost:5173');
  });

  it('returns false in production when CORS_ORIGINS is empty', () => {
    expect(buildCorsOriginMatcher('', true)).toBe(false);
    expect(buildCorsOriginMatcher(undefined, true)).toBe(false);
  });

  it('supports exact origins and wildcard preview domains in production', () => {
    const origins = buildCorsOriginMatcher(
      'https://tomato-client.vercel.app, https://*.vercel.app',
      true,
    );
    expect(Array.isArray(origins)).toBe(true);
    const list = origins as (string | RegExp)[];
    expect(list[0]).toBe('https://tomato-client.vercel.app');
    expect((list[1] as RegExp).test('https://tomato-git-dev-user.vercel.app')).toBe(true);
    expect((list[1] as RegExp).test('https://evil.example.com')).toBe(false);
  });
});
