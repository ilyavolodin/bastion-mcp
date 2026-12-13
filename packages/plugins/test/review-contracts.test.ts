/** Regression tests for the combined code review (review-fixes.md): MED-39. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { toNodeListener } from '../src/channels';
import { discoverItems, extractSubtree, importFromGit } from '../src/git-import';
import { createGitBinaryProvider } from '../src/git-provider';
import { collectOsvPackages } from '../src/validate';

const spawned = vi.hoisted(() => [] as string[][]);
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: (_cmd: string, args: string[], _opts: unknown, done: (...a: unknown[]) => void) => {
    spawned.push(args);
    done(null, '', '');
  },
}));

const file = (path: string, text: string) =>
  ({ path, content: Buffer.from(text), mode: 'file' }) as never;

describe('MED-39 plugin contracts', () => {
  it('stops an import whose signal is aborted before it asks the server', async () => {
    let asked = 0;
    const reason = new Error('gave up');
    await expect(
      importFromGit({
        url: 'https://git.test/r.git',
        ref: 'main',
        http: {
          request: async () => {
            asked += 1;
            throw new Error('asked');
          },
        },
        signal: AbortSignal.abort(reason),
      }),
    ).rejects.toBe(reason);
    expect(asked).toBe(0);
  });

  it('reads the packages of a bun.lock', () => {
    const lock = `{
  "lockfileVersion": 1,
  "packages": {
    "left-pad": ["left-pad@1.3.0", "", {}, "sha512-x"],
    "@scope/a": ["@scope/a@2.0.0", "", {}, "sha512-y"],
  },
}`;
    expect(
      collectOsvPackages([file('bun.lock', lock)]).map((p) => `${p.name}@${p.version}`),
    ).toEqual(expect.arrayContaining(['left-pad@1.3.0', '@scope/a@2.0.0']));
  });

  it('reads "." as the root of the repository', () => {
    const marketplace = JSON.stringify({
      name: 'm',
      owner: { name: 'o' },
      plugins: [{ name: 'p', source: '.' }],
    });
    const items = discoverItems([file('.claude-plugin/marketplace.json', marketplace)]);
    expect(items).toContainEqual(expect.objectContaining({ name: 'p', dir: '' }));
  });

  it('takes "." and "./x" as subtree paths', () => {
    const files = [file('x/a.md', 'a')];
    expect(extractSubtree(files, '.')).toHaveLength(1);
    expect(extractSubtree(files, './x')).toMatchObject([{ path: 'a.md' }]);
  });

  it('ends git options before the repository address', async () => {
    const provider = createGitBinaryProvider({ urlFor: () => '--upload-pack=x' });
    const target = { provider: 'github', repo: 'a/b', branch: 'main' } as never;
    await provider.getBranchHead(target, 't');
    await provider.push(target, 't', { gitdir: 'g', commit: 'c', tags: [] } as never);
    for (const args of spawned) {
      expect(args.indexOf('--')).toBeGreaterThan(-1);
      expect(args.indexOf('--')).toBeLessThan(args.indexOf('--upload-pack=x'));
    }
    expect(spawned).toHaveLength(2);
  });
});

describe('MED-39 the Node listener', () => {
  const serve = async (handler: Parameters<typeof toNodeListener>[0]) => {
    const server = http.createServer(toNodeListener(handler));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { server, port: (server.address() as AddressInfo).port };
  };

  it('answers 400 to a request whose Host is no address', async () => {
    const { server, port } = await serve(async () => new Response('ok'));
    const reply = await new Promise<string>((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () =>
        socket.write('GET / HTTP/1.1\r\nHost: [\r\nConnection: close\r\n\r\n'),
      );
      let text = '';
      socket.on('data', (d) => {
        text += d;
      });
      socket.on('close', () => resolve(text));
      setTimeout(() => socket.destroy(), 1000);
    });
    server.close();
    expect(reply).toMatch(/^HTTP\/1\.1 400/);
  });

  it('cuts the connection when the body fails partway, without an unhandled error', async () => {
    const { server, port } = await serve(
      async () =>
        new Response(
          new ReadableStream({
            start: (c) => c.enqueue(new Uint8Array([1])),
            pull: (c) => c.error(new Error('broke')),
          }),
        ),
    );
    const read = fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1500) }).then(
      (r) => r.arrayBuffer(),
    );
    await expect(read).rejects.toThrow(/terminated|fetch failed|socket/);
    server.closeAllConnections();
    server.close();
  });

  it('does not read the body it will not send for HEAD', async () => {
    let cancelled = false;
    const { server, port } = await serve(
      async () =>
        new Response(
          new ReadableStream({
            cancel: () => {
              cancelled = true;
            },
          }),
        ),
    );
    const res = await fetch(`http://127.0.0.1:${port}/`, {
      method: 'HEAD',
      signal: AbortSignal.timeout(1500),
    });
    server.closeAllConnections();
    server.close();
    expect(res.status).toBe(200);
    expect(cancelled).toBe(true);
  });
});
