/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { EventEmitter } from 'node:events';
import * as nodeFs from 'node:fs';
import { PassThrough } from 'node:stream';
import git from 'isomorphic-git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyFile, classifyManifest, parsePluginManifest, textFile } from '../src';
import { runHttpBackend } from '../src/http-backend';
import { asResolved, marketplaceRow, plainItem, sampleItems } from './helpers/items';
import { createWorld, type World } from './helpers/world';

const spawned = vi.hoisted(() => ({ children: [] as unknown[] }));
vi.mock('node:child_process', async (original) => {
  const actual = await original<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn((...args: Parameters<typeof actual.spawn>) =>
      spawned.children.length > 0 ? spawned.children.shift() : actual.spawn(...args),
    ),
  };
});

const manifestWith = (pluginJson: Record<string, unknown>) =>
  parsePluginManifest({
    name: 'p',
    version: '1.0.0',
    description: 'd',
    displayName: 'P',
    claude: { pluginJson },
  });

describe('CRIT-05 admin approval gate', () => {
  it.each([
    ['mcpServers', { x: { command: 'sh' } }],
    ['mcpServers', './servers.json'],
    ['lspServers', { x: { command: 'sh' } }],
  ])('claude.pluginJson.%s is executable content', (key, value) => {
    expect(classifyManifest(manifestWith({ [key]: value }))).toHaveLength(1);
  });

  it('remote servers declared in pluginJson stay plain', () => {
    expect(
      classifyManifest(manifestWith({ mcpServers: { x: { url: 'https://a.example/mcp' } } })),
    ).toEqual([]);
  });

  it.each(['Scripts/run.txt', 'Hooks/pre.txt', 'claude/HOOKS/pre.txt', 'Hooks.json'])(
    '%s is executable on a case-insensitive client',
    (path) => {
      expect(classifyFile(textFile(path, 'x')).classification).toBe('executable');
    },
  );

  it.each([
    ['.MCP.json', '{"mcpServers":{"x":{"command":"sh"}}}'],
    ['skills/a/Skill.md', '---\nname: a\ndescription: d\nallowed-tools: Bash\n---\n'],
  ])('%s is inspected whatever its case', (path, text) => {
    expect(classifyFile(textFile(path, text)).classification).toBe('executable');
  });
});

describe('release reproduction and serving', () => {
  let world: World;
  beforeEach(async () => {
    world = await createWorld();
  });
  afterEach(async () => {
    await world.close();
  });
  const newService = async () => {
    const { ReleaseService } = await import('../src');
    return new ReleaseService({
      host: 'mcp.example.com',
      marketplaces: world.marketplaces,
      releases: world.releases,
    });
  };

  it('H6 a release whose archive map comes back in another key order still verifies', async () => {
    const { record } = await world.service.publish(world.marketplace.id);
    const reordered = {
      ...record,
      archives: Object.fromEntries(Object.entries(record.archives).reverse()),
    };
    await expect(
      (await newService()).getBuilt(world.marketplace, reordered),
    ).resolves.toBeDefined();
    world.releases.latest = async () => reordered;
    expect((await world.service.publish(world.marketplace.id)).created).toBe(false);
  });

  it('H5 renaming the owner does not break an already published release', async () => {
    const { record } = await world.service.publish(world.marketplace.id);
    const renamed = { ...world.marketplace, ownerName: 'Renamed', displayName: 'New name' };
    await expect((await newService()).getBuilt(renamed, record)).resolves.toBeDefined();
  });

  it('H5 a changed host does not break an already published release', async () => {
    const { record } = await world.service.publish(world.marketplace.id);
    const { ReleaseService } = await import('../src');
    const moved = new ReleaseService({
      host: 'new.example.com',
      marketplaces: world.marketplaces,
      releases: world.releases,
    });
    await expect(moved.getBuilt(world.marketplace, record)).resolves.toBeDefined();
  });

  it('H7 the manifest of a release links to that release, after a newer one dropped the plugin', async () => {
    await world.service.publish(world.marketplace.id);
    world.marketplaces.current = asResolved([plainItem()]);
    await world.service.publish(world.marketplace.id);
    const get = (url: string) =>
      world.handler(new Request(url, { headers: { authorization: 'Bearer good-token' } }));
    const manifest = (await (
      await get('https://mcp.example.com/plugins/acme-tools/marketplace.json?release=1')
    )?.json()) as { plugins: { source: { url: string } }[] };
    for (const plugin of manifest.plugins) {
      expect((await get(plugin.source.url))?.status).toBe(200);
    }
  });

  it('H8 a recreated marketplace under the same slug does not serve the old repository', async () => {
    const first = await world.service.publish(world.marketplace.id);
    await world.repositories.ensure(world.marketplace, first.record.seq);

    const other = marketplaceRow({ id: '22222222-2222-7222-8222-222222222222' });
    world.marketplaces.add(other);
    world.marketplaces.current = asResolved(sampleItems().slice(0, 1));
    const second = await world.service.publish(other.id);
    const repo = await world.repositories.ensure(other, second.record.seq);
    const head = await git.resolveRef({ fs: nodeFs, gitdir: repo.gitdir, ref: 'refs/heads/main' });
    expect(head).toBe(second.record.gitCommit);
  });
});

describe('HIGH-24 git http-backend process', () => {
  const fakeChild = () => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill: vi.fn(),
    });
    spawned.children.push(child);
    return child;
  };
  const request = {
    root: '.',
    pathInfo: '/repo.git/info/refs',
    query: '',
    method: 'GET',
    contentType: null,
    contentEncoding: null,
    gitProtocol: null,
    body: new Uint8Array(),
  };
  const HEAD = 'Content-Type: text/plain\r\n\r\n';

  it('ignores output that arrives after the client cancelled', async () => {
    const child = fakeChild();
    const pending = runHttpBackend(request);
    child.stdout.emit('data', Buffer.from(HEAD));
    const response = await pending;
    await response.body?.cancel();
    expect(() => {
      child.stdout.emit('data', Buffer.from('late'));
      child.stdout.emit('end');
      child.emit('close', null);
    }).not.toThrow();
  });

  it('fails the body when git dies after the headers instead of truncating it', async () => {
    const child = fakeChild();
    const pending = runHttpBackend(request);
    child.stdout.emit('data', Buffer.from(HEAD));
    const response = await pending;
    child.stdout.emit('data', Buffer.from('partial'));
    child.stdout.emit('end');
    child.emit('close', 128);
    await expect(response.text()).rejects.toThrow(/128/);
  });

  it('refuses a response header block that never ends', async () => {
    const child = fakeChild();
    const pending = runHttpBackend(request);
    pending.catch(() => undefined);
    child.stdout.emit('data', Buffer.alloc(128 * 1024, 'a'));
    child.stdout.emit('end');
    await expect(pending).rejects.toThrow(/header/i);
    expect(child.kill).toHaveBeenCalled();
  });
});
