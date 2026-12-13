/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AeadError, type Keyring, openJson, sealJson } from '../src/aead';
import { ConfigError, loadConfig, parseConfigFile } from '../src/config';
import { paginate } from '../src/cursor';
import {
  classifyAddress,
  ipInCidr,
  isAddressDenied,
  isMetadataAddress,
  tryParseEgressRule,
} from '../src/net';
import { resolveOrgSettings } from '../src/org-settings';
import { serverSpecSchema, serverSpecTemplates } from '../src/server-spec';
import { resolveTemplate, TemplateError } from '../src/template';
import { TtlCache } from '../src/ttl-cache';

const env = {
  BASTION_PUBLIC_URL: 'https://mcp.acme.com',
  BASTION_DATABASE_URL: 'postgres://u:p@localhost:5432/bastion',
  BASTION_REDIS_URL: 'redis://localhost:6379',
  BASTION_INTERNAL_SECRET: 'x'.repeat(32),
};

describe('CRIT-03 CIDR validation', () => {
  it('an empty prefix matches nothing instead of everything', () => {
    expect(ipInCidr('8.8.8.8', '10.0.0.1/')).toBe(false);
    expect(isAddressDenied('10.1.2.3', { allowCidrs: ['192.168.0.1/'] })).toBe(true);
  });

  it.each(['10.0.0.0/abc', '10.0.0.0/33', 'fd00::/129', '10.0.0.0/8/9', '10.0.0.0/-1'])(
    'the invalid CIDR %s matches nothing and does not throw',
    (cidr) => {
      expect(ipInCidr(cidr.startsWith('fd') ? 'fd00::1' : '10.0.0.1', cidr)).toBe(false);
    },
  );

  it.each(['BASTION_PRIVATE_UPSTREAM_CIDRS', 'BASTION_CLUSTER_CIDRS'])(
    'startup refuses an invalid CIDR in %s',
    (key) => {
      expect(() => loadConfig({ ...env, [key]: '10.0.0.1/' })).toThrow(ConfigError);
      expect(() => loadConfig({ ...env, [key]: '10.0.0.0/8, fd00::/8' })).not.toThrow();
    },
  );
});

describe('CRIT-04 non-canonical IPv6', () => {
  it.each([
    '0:0:0:0:0:ffff:127.0.0.1',
    '0000:0000:0000:0000:0000:ffff:7f00:0001',
    '::FFFF:7f00:1',
    '64:ff9b::127.0.0.1',
    '::ffff:0:127.0.0.1',
    '0:0:0:0:0:0:0:1',
  ])('%s is loopback', (ip) => {
    expect(classifyAddress(ip)).toBe('loopback');
    expect(isAddressDenied(ip, {})).toBe(true);
  });

  it.each([
    'FD00:EC2::254',
    'fd00:0ec2::254',
    'fd00:ec2:0:0:0:0:0:254',
    '0:0:0:0:0:ffff:a9fe:a9fe',
  ])('%s is the metadata address even when its range is allowed', (ip) => {
    expect(isMetadataAddress(ip)).toBe(true);
    expect(isAddressDenied(ip, { allowCidrs: ['fc00::/7', '169.254.0.0/16'] })).toBe(true);
  });

  it('keeps zoned link-local addresses denied', () => {
    expect(isAddressDenied('fe80::1%eth0', {})).toBe(true);
  });
});

describe('MED-40 core contracts', () => {
  it('parses IPv6 egress hosts without reading the last group as a port', () => {
    expect(tryParseEgressRule('2001:db8::1')).toEqual({
      kind: 'host',
      host: '2001:db8::1',
      port: undefined,
    });
    expect(tryParseEgressRule('[2001:db8::1]:8443')).toEqual({
      kind: 'host',
      host: '2001:db8::1',
      port: 8443,
    });
  });

  it('rejects a CIDR rule with more than one slash', () => {
    expect(tryParseEgressRule('10.0.0.0/8/junk')).toBeNull();
  });

  it('paginate never returns a cursor that does not advance', () => {
    const page = paginate([1, 2, 3], { pageSize: 0, endpointHash: 'h' });
    expect(page.items.length).toBeGreaterThan(0);
  });

  it('TtlCache with max 0 holds nothing', () => {
    const cache = new TtlCache<string, number>({ ttlMs: 1000, max: 0 });
    cache.set('a', 1);
    expect(cache.size).toBe(0);
  });

  it('a config file ignores null values and refuses nested objects', () => {
    expect(parseConfigFile('BASTION_KMS_KEY:\nBASTION_ROLE: ui')).toEqual({ BASTION_ROLE: 'ui' });
    expect(() => parseConfigFile('BASTION_KMS_KEY:\n  path: /k')).toThrow(ConfigError);
  });

  it('the previous internal secret must be at least 32 bytes', () => {
    expect(() => loadConfig({ ...env, BASTION_INTERNAL_SECRET_PREVIOUS: 'short' })).toThrow(
      ConfigError,
    );
  });

  it('serverSpecTemplates covers a remote url and its variables, and the url is validated', () => {
    const spec = serverSpecSchema.parse({
      type: 'remote',
      transport: 'streamable-http',
      url: 'https://{{var.HOST}}/mcp',
      variables: { HOST: { name: 'HOST', value: '{{var.OTHER}}' } },
      auth: { mode: 'none' },
    });
    expect(serverSpecTemplates(spec)).toEqual(
      expect.arrayContaining(['https://{{var.HOST}}/mcp', '{{var.OTHER}}']),
    );
    expect(serverSpecSchema.safeParse({ ...spec, url: 'https://{{nope.HOST}}/mcp' }).success).toBe(
      false,
    );
  });
});

describe('HIGH-19 template lookup stays on own properties', () => {
  it.each(['{{var.toString}}', '{{secret.constructor}}', '{{var.__proto__}}'])(
    '%s has no value',
    (template) => {
      expect(() => resolveTemplate(template, { var: {}, secret: {} })).toThrow(TemplateError);
    },
  );
});

describe('LOW-13 sealed tokens and settings', () => {
  const ring: Keyring = { activeKid: 'k1', keys: new Map([['k1', randomBytes(32)]]) };

  it('a token relabelled with another prefix does not open', () => {
    const token = sealJson({ a: 1 }, ring, { prefix: 'one.' });
    expect(() => openJson(`two.${token.slice(4)}`, ring, { prefix: 'two.' })).toThrow(AeadError);
  });

  it('sealing undefined is an AeadError', () => {
    expect(() => sealJson(undefined, ring, { prefix: 'p.' })).toThrow(AeadError);
  });

  it('an undefined stored value keeps the default', () => {
    expect(resolveOrgSettings({ logs: undefined }).logs.retentionDays).toBe(30);
  });
});
