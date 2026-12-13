/** Regression tests for the combined code review (review-fixes.md): LOW-16. */
import http from 'node:http';
import net from 'node:net';
import { sha256Hex } from '@bastion-mcp/core';
import { describe, expect, it } from 'vitest';
import { parseProcSample } from '../src/bwrap/limits';
import { mirrorRules } from '../src/egress/policy';
import { createEgressProxy } from '../src/egress/proxy';
import { parseRunnerAddress } from '../src/runner-client';
import { extractNpmPackages } from '../src/supply-chain';

describe('LOW-16 sandbox edge cases', () => {
  it('skips a lockfile dependency that is null', () => {
    const lock = JSON.stringify({ lockfileVersion: 1, dependencies: { a: null } });
    expect(extractNpmPackages(lock)).toEqual([]);
  });

  it('brackets an IPv6 mirror host in its rule', () => {
    expect(mirrorRules(['http://[::1]:8080/simple'])).toEqual(['[::1]:8080']);
  });

  it('reads no process sample from text without the command field', () => {
    expect(parseProcSample(1, 'garbage 1 2 3 4', '')).toBeNull();
  });

  it('refuses a unix address without a path', () => {
    expect(() => parseRunnerAddress('unix:')).toThrow(TypeError);
  });

  it('matches a plain-HTTP host with a trailing dot like a tunnel does', async () => {
    const asked: string[] = [];
    const target = http.createServer((_req, res) => res.end('ok'));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const targetPort = (target.address() as net.AddressInfo).port;
    const proxy = createEgressProxy({
      policies: {
        get: async () => ({
          tokenSha256: sha256Hex('tok'),
          allow: [`web.test:${targetPort}`, '127.0.0.0/8'],
          phase: 'running',
        }),
      },
      audit: { record: () => undefined },
      resolver: async (host) => {
        asked.push(host);
        return ['127.0.0.1'];
      },
      connect: () => net.connect({ host: '127.0.0.1', port: targetPort }),
    });
    const { port } = await proxy.listenTcp(0, '127.0.0.1');
    const status = await new Promise<number>((resolve, reject) => {
      http
        .request(
          {
            host: '127.0.0.1',
            port,
            path: `http://web.test.:${targetPort}/`,
            headers: {
              'proxy-authorization': `Basic ${Buffer.from('inst-1:tok').toString('base64')}`,
            },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        )
        .on('error', reject)
        .end();
    });
    await proxy.close();
    target.close();
    expect(asked).toEqual(['web.test']);
    expect(status).toBe(200);
  });
});
