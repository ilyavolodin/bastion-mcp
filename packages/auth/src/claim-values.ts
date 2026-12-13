/** How values are read out of OIDC claims: shared by login (`oauth/idp`) and provisioning (`identity`). */

const MAX_GROUPS = 500;
const MAX_GROUP_LENGTH = 256;

/** A claim by its name, or by a dotted path such as `realm_access.roles`. */
export const readClaim = (claims: Record<string, unknown>, path: string): unknown => {
  if (path in claims) return claims[path];
  let current: unknown = claims;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
};

/** Group names from a list or a comma-separated string: trimmed, unique, bounded. */
export const groupList = (value: unknown): string[] => {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  const cleaned = raw
    .filter((g): g is string => typeof g === 'string')
    .map((g) => g.trim())
    .filter((g) => g.length > 0 && g.length <= MAX_GROUP_LENGTH);
  return [...new Set(cleaned)].slice(0, MAX_GROUPS);
};

/** The display name claim, when it holds text. */
export const nameClaim = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
