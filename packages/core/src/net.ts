import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * Address checks shared by the egress proxy (8.8), remote connectors (8.9) and SSRF tests (23.3).
 * Pure functions: callers resolve DNS once and pass the resolved address.
 */

export type AddressClass =
  | 'public'
  | 'loopback'
  | 'link-local'
  | 'private'
  | 'cgnat'
  | 'ula'
  | 'unspecified'
  | 'multicast'
  | 'reserved';

type Family = 'ipv4' | 'ipv6';

const RANGES: { cidr: string; family: Family; klass: AddressClass }[] = [
  { cidr: '0.0.0.0/8', family: 'ipv4', klass: 'unspecified' },
  { cidr: '10.0.0.0/8', family: 'ipv4', klass: 'private' },
  { cidr: '100.64.0.0/10', family: 'ipv4', klass: 'cgnat' },
  { cidr: '127.0.0.0/8', family: 'ipv4', klass: 'loopback' },
  { cidr: '169.254.0.0/16', family: 'ipv4', klass: 'link-local' },
  { cidr: '172.16.0.0/12', family: 'ipv4', klass: 'private' },
  { cidr: '192.0.0.0/24', family: 'ipv4', klass: 'reserved' },
  { cidr: '192.168.0.0/16', family: 'ipv4', klass: 'private' },
  { cidr: '198.18.0.0/15', family: 'ipv4', klass: 'reserved' },
  { cidr: '224.0.0.0/4', family: 'ipv4', klass: 'multicast' },
  { cidr: '240.0.0.0/4', family: 'ipv4', klass: 'reserved' },
  { cidr: '::/128', family: 'ipv6', klass: 'unspecified' },
  { cidr: '::1/128', family: 'ipv6', klass: 'loopback' },
  { cidr: 'fc00::/7', family: 'ipv6', klass: 'ula' },
  { cidr: 'fe80::/10', family: 'ipv6', klass: 'link-local' },
  { cidr: 'ff00::/8', family: 'ipv6', klass: 'multicast' },
];

const blockLists = RANGES.map((range) => {
  const list = new BlockList();
  const [net, prefix] = range.cidr.split('/') as [string, string];
  list.addSubnet(net, Number(prefix), range.family);
  return { ...range, list };
});

const familyOf = (ip: string): Family | null => {
  const v = isIP(ip);
  return v === 4 ? 'ipv4' : v === 6 ? 'ipv6' : null;
};

/** The canonical (lowercase, compressed) spelling of an IPv6 literal, without its zone; other input is returned as is. */
const canonicalIpv6 = (ip: string): string => {
  const bare = ip.split('%', 1)[0] as string;
  return isIP(bare) === 6 ? new URL(`http://[${bare}]`).hostname.slice(1, -1) : ip;
};

/** The eight 16-bit groups of a canonical IPv6 address. */
const ipv6Groups = (address: string): number[] => {
  const [head = '', tail] = address.split('::');
  const parse = (part: string) =>
    part === '' ? [] : part.split(':').map((g) => Number.parseInt(g, 16));
  const left = parse(head);
  if (tail === undefined) return left;
  const right = parse(tail);
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
};

/** First six groups of the prefixes that carry an IPv4 address: mapped, translated and NAT64. */
const IPV4_CARRIERS = ['0,0,0,0,0,65535', '0,0,0,0,65535,0', '100,65435,0,0,0,0'];

/**
 * The canonical form of an address: an IPv6 literal that embeds an IPv4 one (`::ffff:a.b.c.d`, `::ffff:0:a.b.c.d`,
 * `64:ff9b::a.b.c.d`, in any spelling) becomes that IPv4; any other IPv6 literal is compressed and lowercased.
 */
const unmap = (ip: string): string => {
  const canonical = canonicalIpv6(ip);
  if (isIP(canonical) !== 6) return canonical;
  const groups = ipv6Groups(canonical);
  if (!IPV4_CARRIERS.includes(groups.slice(0, 6).join(','))) return canonical;
  const [hi, lo] = groups.slice(6) as [number, number];
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
};

/** Classifies a literal IP. Unparseable input is `reserved`, so callers fail closed. */
export const classifyAddress = (ip: string): AddressClass => {
  const address = unmap(ip);
  const family = familyOf(address);
  if (!family) return 'reserved';
  for (const range of blockLists) {
    if (range.family === family && range.list.check(address, family)) return range.klass;
  }
  return 'public';
};

/**
 * Normalizes IPv4 literals written as one decimal number, octal or hex parts (inet_aton forms),
 * the encodings SSRF payloads use. Returns null when `host` is not an IPv4 literal.
 */
export const normalizeIpLiteral = (host: string): string | null => {
  if (isIP(host)) return host;
  const parts = host.split('.');
  if (parts.length === 0 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    let n: number;
    if (/^0x[0-9a-f]+$/i.test(part)) n = Number.parseInt(part, 16);
    else if (/^0[0-7]+$/.test(part)) n = Number.parseInt(part, 8);
    else if (/^(0|[1-9]\d*)$/.test(part)) n = Number.parseInt(part, 10);
    else return null;
    nums.push(n);
  }
  const last = nums.pop() as number;
  if (nums.some((n) => n > 255) || last >= 256 ** (4 - nums.length)) return null;
  let value = last;
  nums.forEach((n, i) => {
    value += n * 256 ** (3 - i);
  });
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join('.');
};

type Cidr = { net: string; prefix: number; family: Family };

/** `address/prefix` with a prefix that fits the family; null for anything else. */
const parseCidr = (cidr: string): Cidr | null => {
  const [net, prefix, ...rest] = cidr.split('/');
  const family = net ? familyOf(net) : null;
  if (!net || !family || rest.length > 0 || !/^\d{1,3}$/.test(prefix ?? '')) return null;
  const bits = Number(prefix);
  return bits <= (family === 'ipv4' ? 32 : 128) ? { net, prefix: bits, family } : null;
};

export const isValidCidr = (cidr: string): boolean => parseCidr(cidr) !== null;

export const ipInCidr = (ip: string, cidr: string): boolean => {
  const parsed = parseCidr(cidr);
  const address = unmap(ip);
  const family = familyOf(address);
  if (!parsed || family !== parsed.family) return false;
  const list = new BlockList();
  list.addSubnet(parsed.net, parsed.prefix, parsed.family);
  return list.check(address, family);
};

export type AddressPolicy = {
  /** CIDRs that may be reached even though they are private (admin-authored entries, egress allow). */
  allowCidrs?: readonly string[];
  /** Pod and service CIDRs that are always denied (`BASTION_CLUSTER_CIDRS`). */
  clusterCidrs?: readonly string[];
};

/** In canonical form: `unmap` reduces every spelling to these. */
const METADATA_ADDRESSES: readonly string[] = ['169.254.169.254', 'fd00:ec2::254'];

const CLASS_WORDS: Partial<Record<AddressClass, string>> = {
  loopback: 'this machine itself (loopback)',
  'link-local': 'a link-local address',
  private: 'a private network address',
  cgnat: 'a carrier-grade NAT (shared) address',
  ula: 'a private network address',
};

export const isMetadataAddress = (ip: string): boolean => METADATA_ADDRESSES.includes(unmap(ip));

/** The kind of a refused address, in words (`a private network address`). */
export const describeAddressKind = (address: string): string =>
  isMetadataAddress(address)
    ? 'the cloud metadata address'
    : (CLASS_WORDS[classifyAddress(address)] ?? 'an address that is not publicly routable');

/**
 * What a person needs to know when an outbound connection is refused: which name resolved to which address, why that
 * is refused, and the one way out (`BASTION_PRIVATE_UPSTREAM_CIDRS`, set by an administrator).
 */
export const blockedAddressMessage = (label: string, address: string): string => {
  if (isMetadataAddress(address)) {
    return `${label} resolves to ${address}, the cloud metadata address, which is never allowed`;
  }
  const kind = CLASS_WORDS[classifyAddress(address)] ?? 'an address that is not publicly routable';
  const mask = address.includes(':') ? 128 : 32;
  return `${label} resolves to ${address}, ${kind}. Bastion only reaches private networks that an administrator allows: add ${address}/${mask} (or the network it belongs to) to BASTION_PRIVATE_UPSTREAM_CIDRS and restart Bastion`;
};

/** True when connecting to the resolved address must be refused (8.8). */
export const isAddressDenied = (ip: string, policy: AddressPolicy): boolean => {
  const address = unmap(ip);
  if (METADATA_ADDRESSES.includes(address)) return true;
  if (policy.clusterCidrs?.some((cidr) => ipInCidr(address, cidr))) return true;
  if (classifyAddress(address) === 'public') return false;
  return !policy.allowCidrs?.some((cidr) => ipInCidr(address, cidr));
};

// --- Egress allowlist (8.8) --------------------------------------------------------------------------------------
export type EgressRule =
  | { kind: 'host'; host: string; port: number | undefined }
  | { kind: 'suffix'; suffix: string; port: number | undefined }
  | { kind: 'cidr'; cidr: string };

const HOSTNAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** Parses `host[:port]`, `*.suffix[:port]` or a CIDR; returns null for anything else. */
export const tryParseEgressRule = (raw: string): EgressRule | null => {
  const value = raw.trim().toLowerCase();
  if (value.includes('/')) return isValidCidr(value) ? { kind: 'cidr', cidr: value } : null;
  if (familyOf(value) === 'ipv6') return { kind: 'host', host: value, port: undefined };
  const bracketed = /^\[([^\]]*)\](?::(\d{1,5}))?$/.exec(value);
  if (bracketed) {
    const host = bracketed[1] as string;
    const port = bracketed[2] === undefined ? undefined : Number(bracketed[2]);
    const valid = familyOf(host) === 'ipv6' && (port === undefined || (port >= 1 && port <= 65535));
    return valid ? { kind: 'host', host, port } : null;
  }
  const portMatch = /^(.*?)(?::(\d{1,5}))?$/.exec(value);
  const hostPart = portMatch?.[1] ?? '';
  const port = portMatch?.[2] === undefined ? undefined : Number(portMatch[2]);
  if (port !== undefined && (port < 1 || port > 65535)) return null;
  if (hostPart.startsWith('*.')) {
    const suffix = hostPart.slice(2);
    return HOSTNAME.test(suffix) ? { kind: 'suffix', suffix, port } : null;
  }
  return HOSTNAME.test(hostPart) || familyOf(hostPart)
    ? { kind: 'host', host: hostPart, port }
    : null;
};

export const parseEgressRule = (raw: string): EgressRule => {
  const rule = tryParseEgressRule(raw);
  if (!rule) throw new TypeError(`invalid egress rule "${raw}"`);
  return rule;
};

export const isValidEgressRule = (raw: string): boolean => tryParseEgressRule(raw) !== null;

/** Whether `host:port` is allowed. Ports default to 443 for CONNECT and 80 for plain HTTP. */
export const matchEgressRule = (
  host: string,
  port: number,
  rules: readonly string[],
  options: { protocol: 'connect' | 'http' },
): boolean => {
  const target = host.toLowerCase().replace(/^\[|\]$/g, '');
  const defaultPort = options.protocol === 'connect' ? 443 : 80;
  return rules.some((raw) => {
    const rule = tryParseEgressRule(raw);
    if (!rule) return false;
    if (rule.kind === 'cidr') return familyOf(target) !== null && ipInCidr(target, rule.cidr);
    if ((rule.port ?? defaultPort) !== port) return false;
    if (rule.kind === 'host') return rule.host === target;
    return target.endsWith(`.${rule.suffix}`);
  });
};

/** 4 or 6 for an IP literal. */
export const addressFamily = (ip: string): 4 | 6 => (isIP(ip) === 6 ? 6 : 4);

/**
 * `lookup` for undici/`net.connect` that always answers the pre-validated address, whatever name is asked:
 * resolve once, check, then connect to that exact address (DNS-rebinding safe, 8.8, 8.9).
 */
export const pinnedLookup =
  (pinned: { address: string; family: number }): LookupFunction =>
  (_hostname, options, callback) => {
    if (options.all) {
      (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
        { address: pinned.address, family: pinned.family },
      ]);
    } else {
      callback(null, pinned.address, pinned.family);
    }
  };

// --- URL guard (8.8, 8.9, 9.6) -------------------------------------------------------------------------------------
export type UrlCheckReason =
  | 'invalid-url'
  | 'scheme'
  | 'credentials'
  | 'insecure'
  | 'unresolvable'
  | 'blocked-address';

/** Thrown by `resolveAndCheckUrl`; callers map `reason` to their own error type and wording. */
export class UrlCheckError extends Error {
  constructor(
    readonly reason: UrlCheckReason,
    message: string,
    readonly detail?: { host?: string; address?: string },
  ) {
    super(message);
    this.name = 'UrlCheckError';
  }
}

export type UrlCheckOptions = {
  addressPolicy?: AddressPolicy;
  /** Resolves a hostname to every address; defaults to the system resolver. */
  lookup?: (host: string) => Promise<string[]>;
  /** Plain http is refused unless this says yes (checked before resolving). */
  allowHttp?: (url: URL, hostname: string) => boolean;
  /** Plain http is also accepted when this says yes for the resolved addresses (checked after the address policy). */
  allowHttpAddresses?: (addresses: readonly string[]) => boolean;
};

export type CheckedUrl = {
  url: URL;
  hostname: string;
  addresses: string[];
  address: string;
  family: 4 | 6;
};

const systemLookup = async (host: string): Promise<string[]> =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

/**
 * The one SSRF guard: parses the URL, refuses non-http(s) schemes and embedded credentials, resolves the host ONCE
 * (literal and inet_aton forms are normalized first), refuses every denied address, and refuses plain http unless a
 * caller hook allows it. The caller connects to the returned `address` (DNS-rebinding safe).
 */
export const resolveAndCheckUrl = async (
  raw: string,
  options: UrlCheckOptions = {},
): Promise<CheckedUrl> => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlCheckError('invalid-url', 'invalid URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new UrlCheckError('scheme', `URL scheme ${url.protocol} is not allowed`);
  }
  if (url.username || url.password) throw new UrlCheckError('credentials', 'credentials in URL');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const plain = url.protocol === 'http:';
  const httpAllowedByHost = plain && options.allowHttp?.(url, hostname) === true;
  if (plain && !httpAllowedByHost && !options.allowHttpAddresses) {
    throw new UrlCheckError('insecure', 'https is required', { host: hostname });
  }
  const literal = isIP(hostname) ? hostname : normalizeIpLiteral(hostname);
  let addresses: string[];
  if (literal) addresses = [literal];
  else {
    try {
      addresses = await (options.lookup ?? systemLookup)(hostname);
    } catch {
      throw new UrlCheckError('unresolvable', 'host did not resolve', { host: hostname });
    }
  }
  const first = addresses[0];
  if (first === undefined) {
    throw new UrlCheckError('unresolvable', 'host did not resolve', { host: hostname });
  }
  const policy = options.addressPolicy ?? {};
  for (const address of addresses) {
    if (isAddressDenied(address, policy)) {
      throw new UrlCheckError('blocked-address', blockedAddressMessage(hostname, address), {
        host: hostname,
        address,
      });
    }
  }
  if (plain && !httpAllowedByHost && options.allowHttpAddresses?.(addresses) !== true) {
    throw new UrlCheckError('insecure', 'https is required', { host: hostname });
  }
  return { url, hostname, addresses, address: first, family: addressFamily(first) };
};
