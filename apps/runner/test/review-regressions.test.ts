/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { mkdtemp } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HttpRunnerClient, parseRunnerAddress, startAndWait } from '@bastion-mcp/sandbox';
import { type StartRequest, startRequestSchema } from '@bastion-mcp/sandbox/protocol';
import { describe, expect, it, vi } from 'vitest';
import { buildNpmPlan, buildUvPlan, type Installer, resolveNpmBinName } from '../src/install';
import { LineSplitter } from '../src/lines';
import { createRunner } from '../src/server';

const base = {
  runtime: 'npm' as const,
  identifier: '@scope/server-x',
  version: '1.2.3',
  egress: { proxyUrl: 'http://inst:tok@10.0.0.5:3128' },
};
const accepts = (extra: Record<string, unknown>): boolean =>
  startRequestSchema.safeParse({ ...base, ...extra }).success;
const parse = (extra: Record<string, unknown> = {}): StartRequest =>
  startRequestSchema.parse({ ...base, ...extra });

describe('HIGH-04 package coordinates cannot inject paths, flags or directives', () => {
  it.each([
    { identifier: '-g' },
    { identifier: '../../etc' },
    { identifier: '@scope/../x' },
    { identifier: 'https://evil.example/x.tgz' },
    { runtime: 'pypi', identifier: 'pkg\n--extra-index-url=https://evil.example' },
    { runtime: 'pypi', identifier: '../../bin/sh' },
    { version: '1.0.0\n--index-url=https://evil.example' },
    { version: 'file:../x' },
    { bin: '../../../bin/sh' },
    { bin: '..' },
  ])('refuses %j', (extra) => {
    expect(accepts(extra)).toBe(false);
  });

  it.each([
    {},
    { identifier: 'JSONStream', version: '^1.0.0', bin: 'json-stream' },
    { runtime: 'pypi', identifier: 'mcp_server.git', version: '2024.1.1.post1+local' },
    { version: 'latest' },
  ])('accepts %j', (extra) => {
    expect(accepts(extra)).toBe(true);
  });

  it('puts package specifiers after --', () => {
    expect(buildNpmPlan(parse()).commands.at(-1)?.args.slice(-2)).toEqual([
      '--',
      '@scope/server-x@1.2.3',
    ]);
    const uv = buildUvPlan(parse({ runtime: 'pypi', identifier: 'x', version: '1' }));
    expect(uv.commands.at(-1)?.args.slice(-2)).toEqual(['--', 'x==1']);
  });

  it('refuses a bin name from package.json that leaves node_modules/.bin', () => {
    expect(() => resolveNpmBinName({ bin: { '../../x': 'a.js' } }, 'x', undefined)).toThrow();
  });
});

describe('HIGH-25 a server that exits while no worker is connected', () => {
  it('still reports its exit to the next connection', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'runner-ws-'));
    const runner = createRunner({
      installer: {
        install: async () => ({
          command: process.execPath,
          args: ['-e', 'setTimeout(() => process.exit(3), 100)'],
        }),
      },
      workspaceDir: workspace,
      home: workspace,
    });
    try {
      const { address } = await runner.listen({ kind: 'tcp', host: '127.0.0.1', port: 0 });
      const client = new HttpRunnerClient(parseRunnerAddress(address), { timeoutMs: 5000 });
      await client.bind('a-very-long-runner-token-0123456789');
      await startAndWait(client, { ...base, env: {} }, { installation: 'i1' });
      await vi.waitFor(() => expect(runner.state).toBe('bound'), { timeout: 5000 });
      const channel = await client.openStdio();
      const exit = new Promise<unknown>((resolve) => {
        channel.handlers = { onexit: resolve, onclose: resolve };
      });
      expect(await exit).toMatchObject({ code: 3 });
      await channel.close();
      // Delivered once: there is nothing left to connect for.
      await expect(client.openStdio()).rejects.toMatchObject({ status: 409 });
    } finally {
      await runner.close();
    }
  });
});

const TOKEN = 't'.repeat(43);

describe('MED-25 the runner during a start', () => {
  const boot = async (installer: Installer) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'runner-med25-'));
    const runner = createRunner({ installer, workspaceDir: dir, home: dir });
    const { address } = await runner.listen({ kind: 'tcp', host: '127.0.0.1', port: 0 });
    return { runner, address };
  };

  it('/v1/stop abandons an install that is still going', async () => {
    let aborted = false;
    const installer: Installer = {
      install: (_req, ctx) =>
        new Promise((_resolve, reject) => {
          const fail = () => {
            aborted = true;
            reject(new Error('aborted'));
          };
          ctx.signal.addEventListener('abort', fail, { once: true });
          setTimeout(fail, 3000).unref();
        }),
    };
    const { runner, address } = await boot(installer);
    const client = new HttpRunnerClient(parseRunnerAddress(address), { timeoutMs: 5000 });
    await client.bind(TOKEN);
    const phases: string[] = [];
    const started = Date.now();
    const run = (async () => {
      for await (const event of client.start(parse())) {
        phases.push(event.phase);
        if (event.phase === 'installing') await client.stop();
      }
    })();
    await run;
    expect(aborted).toBe(true);
    expect(phases.at(-1)).toBe('failed');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(runner.state).toBe('bound');
    await runner.close();
  });

  it('answers a request target it cannot parse instead of crashing', async () => {
    const { runner, address } = await boot({ install: async () => ({ command: 'x', args: [] }) });
    const port = Number(address.split(':').at(-1));
    const status = (lines: string) =>
      new Promise<string>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => socket.write(lines));
        let data = '';
        socket.setTimeout(2000, () => socket.destroy(new Error('no answer')));
        socket.on('data', (chunk) => {
          data += chunk;
          socket.destroy();
          resolve(data.split('\r\n')[0] ?? '');
        });
        socket.on('error', reject);
      });
    expect(await status('GET // HTTP/1.1\r\nHost: r\r\nConnection: close\r\n\r\n')).toContain(
      '400',
    );
    expect(
      await status(
        'GET // HTTP/1.1\r\nHost: r\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
      ),
    ).toContain('400');
    await runner.close();
  });
});

describe('M11 line splitting does not depend on how the stream was chunked', () => {
  const split = (chunks: string[]) => {
    const splitter = new LineSplitter(10);
    const lines = chunks.flatMap((c) => splitter.push(c));
    const rest = splitter.flush();
    return rest === undefined ? lines : [...lines, rest];
  };
  const text = `${'a'.repeat(9000)}\nshort\r\n${'é'.repeat(25)}\nend`;

  it.each([1, 3, 7, 4096, text.length])('gives the same lines in chunks of %i', (size) => {
    const chunks = [];
    for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
    expect(split(chunks)).toEqual(['a'.repeat(10), 'short', 'é'.repeat(10), 'end']);
  });
});
