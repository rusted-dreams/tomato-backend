const DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
];

function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${escaped.replaceAll('*', '[^/]+')}$`);
}

export function buildCorsOriginMatcher(
  corsOriginsEnv: string | undefined,
  isProd: boolean,
): (string | RegExp)[] | false {
  const configured = (corsOriginsEnv ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  const list = isProd ? configured : [...DEV_ORIGINS, ...configured];
  if (list.length === 0) {
    return false;
  }

  return list.map((entry) =>
    entry.includes('*') ? wildcardToRegExp(entry) : entry,
  );
}
