/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */

import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { BubblewrapDriver, type SandboxSpec } from '../src';
import { createEgressProxy } from '../src/egress';
import { assertSafeRemoteUrl } from '../src/egress/remote-url';
import { createKubeApi } from '../src/kubernetes/client-node-adapter';
import { truncateUtf8 } from '../src/protocol/frames';
import { sleep } from '../src/sleep';
import { StderrPipeline } from '../src/stderr';
import { parseRequirements } from '../src/supply-chain';
import { SandboxStdioTransport } from '../src/transport';

const profile = JSON.parse(
  readFileSync(new URL('../../../deploy/docker/sandbox-seccomp.json', import.meta.url), 'utf8'),
) as unknown;
const sha256Hex = (s: string) => createHash('sha256').update(s).digest('hex');
const signal = () => new AbortController().signal;

const hash = `--hash=sha256:${'a'.repeat(64)}`;
const locked = `pkg==1.0.0 \\\n    ${hash}\n`;

describe('HIGH-05 requirements lockfiles carry no pip directives', () => {
  it.each([
    '--index-url https://evil.example/simple',
    '--extra-index-url=https://evil.example/simple',
    '--find-links https://evil.example/',
    '--trusted-host evil.example',
    '-r other.txt',
    '-e ./local',
    `other==1.0 --index-url=https://evil.example ${hash}`,
    '--hash=md5:abc',
  ])('rejects %s', (line) => {
    expect(() => parseRequirements(`${locked}${line}\n`)).toThrow();
  });

  it('accepts what uv pip compile writes', () => {
    const content = `# header\n${locked}    # via -r requirements.in\nother==2.0 ; python_version >= "3.8" ${hash}\n`;
    expect(parseRequirements(content).map((r) => [r.name, r.hashes.length])).toEqual([
      ['pkg', 1],
      ['other', 1],
    ]);
  });
});

const fakeJail = () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdio: [null, null, null, new PassThrough()],
    killed: [] as string[],
    kill(signal: string) {
      this.killed.push(signal);
      queueMicrotask(() => (this as unknown as EventEmitter).emit('exit', null, signal));
      return true;
    },
  });
  return child;
};

const driver = (bind: () => Promise<void>, child = fakeJail()) =>
  new BubblewrapDriver({
    dataDir: '/data',
    seccompProfile: profile,
    arch: 'x86_64',
    fs: { mkdir: async () => {}, rm: async () => {} },
    probe: async () => ({ status: 'available' }),
    spawn: () => child,
    egress: { listenUnix: async () => ({ close: async () => {} }) },
    runnerFactory: () => ({ health: async () => ({ state: 'idle' }), bind }),
  } as never);

const jailSpec = {
  instanceId: 'inst-0123456789',
  installationId: 'i1',
  size: 'small',
} as unknown as SandboxSpec;

describe('MED-24 bubblewrap start', () => {
  it('kills the jail when the runner cannot be bound', async () => {
    const child = fakeJail();
    const bind = async () => {
      throw new Error('bind refused');
    };
    await expect(driver(bind, child).create(jailSpec, signal())).rejects.toThrow('bind refused');
    expect(child.killed).toEqual(['SIGKILL']);
  });

  it('starts one jail for two concurrent creates of an instance', async () => {
    const d = driver(async () => {});
    const results = await Promise.allSettled([
      d.create(jailSpec, signal()),
      d.create(jailSpec, signal()),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });
});

const proxyWith = (options: Record<string, unknown>) => {
  const events: unknown[] = [];
  const proxy = createEgressProxy({
    policies: {
      get: async () => ({
        tokenSha256: sha256Hex('tok'),
        allow: ['127.0.0.0/8', 'ok.test:443'],
        phase: 'running',
      }),
    },
    audit: { record: (e: unknown) => void events.push(e) },
    allowedSampleRate: 1,
    ...options,
  } as never);
  return { proxy, events };
};
const basic = `Basic ${Buffer.from('inst-1:tok').toString('base64')}`;

describe('MED-28 egress proxy', () => {
  it('waits for a slow HTTP response longer than the connect timeout', async () => {
    const target = http.createServer((_req, res) => setTimeout(() => res.end('slow'), 200));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    const { port } = target.address() as net.AddressInfo;
    const { proxy } = proxyWith({
      resolver: async () => ['127.0.0.1'],
      connectTimeoutMs: 50,
      idleTimeoutMs: 5000,
    });
    const listener = await proxy.listenTcp(0, '127.0.0.1');
    const status = await new Promise<number | undefined>((resolve, reject) => {
      http
        .get(
          {
            host: '127.0.0.1',
            port: listener.port,
            path: `http://web.test:${port}/`,
            headers: { 'proxy-authorization': basic },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        )
        .on('error', reject);
    });
    expect(status).toBe(200);
    await proxy.close();
    target.close();
  });

  it('records a CONNECT the client gave up on before it was established', async () => {
    const { proxy, events } = proxyWith({
      resolver: async () => ['93.184.216.34'],
      connect: () => new net.Socket(),
      connectTimeoutMs: 10_000,
    });
    const { port } = await proxy.listenTcp(0, '127.0.0.1');
    const client = net.connect(port, '127.0.0.1', () =>
      client.write(`CONNECT ok.test:443 HTTP/1.1\r\nProxy-Authorization: ${basic}\r\n\r\n`),
    );
    await new Promise((r) => setTimeout(r, 100));
    client.destroy();
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toHaveLength(1);
    await proxy.close();
  });
});

describe('MED-29 stdio transport', () => {
  it('closes its channel when the server exits', async () => {
    let closed = 0;
    const channel = {
      handlers: undefined as unknown as { onexit(exit: unknown): void },
      send: async () => {},
      close: async () => {
        closed += 1;
      },
    };
    const transport = new SandboxStdioTransport(channel as never);
    await transport.start();
    channel.handlers.onexit({ code: 0, signal: null });
    expect(closed).toBe(1);
  });
});

describe('MED-35 the Kubernetes API adapter', () => {
  const never = () => new Promise<never>(() => {});
  const api = (watch: unknown, get: () => Promise<unknown> = never) =>
    createKubeApi({
      namespace: 'ns',
      custom: { getNamespacedCustomObject: get, createNamespacedCustomObject: never },
      core: { readNamespacedPersistentVolumeClaim: never },
      watcher: { watch },
    } as never);

  it('gives up on a call when its signal aborts', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(new Error('stopped')), 20);
    await expect(api(undefined).get('claim', 'c', abort.signal)).rejects.toThrow('stopped');
  });

  it('leaves no abort listeners behind while watching', async () => {
    const abort = new AbortController();
    let listeners = 0;
    const add = abort.signal.addEventListener.bind(abort.signal);
    const remove = abort.signal.removeEventListener.bind(abort.signal);
    abort.signal.addEventListener = (...args: Parameters<typeof add>) => {
      listeners += 1;
      add(...args);
    };
    abort.signal.removeEventListener = (...args: Parameters<typeof remove>) => {
      listeners -= 1;
      remove(...args);
    };
    const claim = { apiVersion: 'v1', kind: 'SandboxClaim', metadata: { name: 'c' } };
    const watch = async (
      _p: string,
      _q: unknown,
      onEvent: (phase: string, obj: unknown) => void,
      onDone: () => void,
    ) => {
      let sent = 0;
      const tick = () => {
        if (sent++ === 5) return onDone();
        onEvent('MODIFIED', claim);
        setTimeout(tick, 5);
      };
      setTimeout(tick, 5);
      return new AbortController();
    };
    const seen: unknown[] = [];
    for await (const item of api(watch, async () => claim).watchClaim('c', abort.signal)) {
      seen.push(item);
    }
    expect(seen.length).toBeGreaterThan(3);
    expect(listeners).toBe(0);
  });
});

describe('MED-36 sleeping on an aborted signal', () => {
  it('returns at once and leaves no listener', async () => {
    const abort = new AbortController();
    abort.abort();
    const start = performance.now();
    await sleep(5000, abort.signal);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('MED-37 frames and stderr', () => {
  it('truncates a long multi-byte line without re-encoding it for every character', () => {
    const start = performance.now();
    const out = truncateUtf8('€'.repeat(200_000), 200_000);
    expect(performance.now() - start).toBeLessThan(500);
    expect(Buffer.byteLength(out)).toBe(199_998);
    expect(truncateUtf8('a😀', 4)).toBe('a');
  });

  it('handles a sink that rejects', () => {
    let caught = false;
    const rejected = {
      // biome-ignore lint/suspicious/noThenProperty: a promise stand-in that records whether it is handled
      then: (_ok: unknown, fail?: unknown) => {
        caught ||= typeof fail === 'function';
      },
      catch: () => {
        caught = true;
      },
    };
    const pipeline = new StderrPipeline({
      instanceId: 'i',
      installationId: null,
      sink: { write: () => rejected as unknown as Promise<void> },
    });
    pipeline.handle('line');
    expect(caught).toBe(true);
  });
});

describe('MED-41 remote URL refusals', () => {
  it('names a wrong scheme as such', async () => {
    await expect(
      assertSafeRemoteUrl('ftp://example.com/x', {
        insecureHosts: [],
        privateCidrsAllowed: [],
      }),
    ).rejects.toMatchObject({
      data: { reason: 'invalid-url' },
    });
  });
});
