/** Loopback, link-local and private ranges: where a reverse proxy or ingress normally connects from. */
const PRIVATE_PROXIES = 'loopback, linklocal, uniquelocal';

/**
 * Fastify `trustProxy` from `BASTION_TRUSTED_PROXIES` (22.3): whose `X-Forwarded-For` is believed. Trusting every
 * peer would let any client choose its address, and with it dodge the login throttle and forge audit entries.
 * A comma-separated list of addresses or CIDRs, `none`, or `all`; private ranges by default.
 */
export const trustedProxies = (value: string | undefined): boolean | string => {
  const setting = value?.trim();
  if (!setting) return PRIVATE_PROXIES;
  if (setting === 'none') return false;
  return setting === 'all' ? true : setting;
};
