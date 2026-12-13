/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { newId } from '@bastion-mcp/core';
import { describe, expect, it } from 'vitest';
import { listPartitions, withPartitionRetry } from '../../src/partitions';
import {
  createBlobStore,
  createCallLogRepository,
  createCatalogEntryRepository,
  createCatalogFileStore,
  createCatalogVersionRepository,
  createInstallationRepository,
  createKeyStore,
  createMarketplaceRepository,
  createMarketplaceStore,
  createOrgSettingsRepository,
  createReleaseStore,
  createRouterRepository,
  createScimStore,
  createSecretRepository,
  createTeamRepository,
  createUserRepository,
  type SecretCodec,
  type SecretKey,
} from '../../src/repositories';
import { dbEnabled, useTestDb } from '../helpers/db';

const author = newId();
const pause = () => new Promise((resolve) => setTimeout(resolve, 400));

describe.skipIf(!dbEnabled())('review regressions: concurrent writers', () => {
  const h = useTestDb();

  /**
   * Runs `write` while another transaction holds an uncommitted change to the same row: `write` reads the old
   * state, then waits on the row lock, and proceeds once the other transaction has committed.
   */
  const whileUncommitted = async (
    other: (tx: Parameters<Parameters<typeof h.db.prisma.$transaction>[0]>[0]) => Promise<unknown>,
    write: () => Promise<unknown>,
  ): Promise<PromiseSettledResult<unknown>> => {
    let racing: Promise<PromiseSettledResult<unknown>[]> | undefined;
    await h.db.prisma.$transaction(async (tx) => {
      await other(tx);
      racing = Promise.allSettled([write()]);
      await pause();
    });
    return (await (racing as Promise<PromiseSettledResult<unknown>[]>))[0] as never;
  };

  const draft = async (slug: string) => {
    const entry = await createCatalogEntryRepository(h.db.prisma).create({
      slug,
      kind: 'skill',
      displayName: slug,
      description: 'd',
      createdBy: author,
    });
    const versions = createCatalogVersionRepository(h.db.prisma);
    const version = await versions.create({
      entryId: entry.id,
      label: '1.0.0',
      serverSpec: {},
      installForm: {},
      createdBy: author,
    });
    return { versions, version };
  };

  it('HIGH-31d an update cannot change a version that is being published', async () => {
    const { versions, version } = await draft('race-update');
    const result = await whileUncommitted(
      (tx) =>
        tx.catalogVersion.update({ where: { id: version.id }, data: { status: 'published' } }),
      () => versions.update(version.id, { changelog: 'sneaked in' }),
    );
    expect(result.status).toBe('rejected');
    expect((await versions.get(version.id))?.changelog).not.toBe('sneaked in');
  });

  it('HIGH-31d a delete cannot remove a version that is being published', async () => {
    const { versions, version } = await draft('race-delete');
    const result = await whileUncommitted(
      (tx) =>
        tx.catalogVersion.update({ where: { id: version.id }, data: { status: 'published' } }),
      () => versions.delete(version.id),
    );
    expect(result.status).toBe('rejected');
    expect(await versions.get(version.id)).not.toBeNull();
  });

  it('HIGH-31b a first write with an If-Match cannot overwrite a concurrent first write', async () => {
    const settings = createOrgSettingsRepository(h.db.prisma);
    const result = await whileUncommitted(
      (tx) =>
        tx.orgSetting.create({
          data: { key: 'endpoints', value: { toolWarnThreshold: 7 }, updatedAt: new Date() },
        }),
      () => settings.set('endpoints', { toolWarnThreshold: 9 }, { ifMatch: '"stale"' }),
    );
    expect(result.status).toBe('rejected');
    expect(await settings.get('endpoints')).toEqual({ toolWarnThreshold: 7 });
  });

  it('HIGH-31a two writers of one signing key leave the winner its private key', async () => {
    const repo = createSecretRepository(h.db.prisma);
    const row = (key: SecretKey, plaintext: string, version: number) => ({
      id: newId(),
      scope: key.scope,
      ownerId: key.ownerId,
      name: key.name,
      version,
      ciphertext: Buffer.from(plaintext),
      iv: Buffer.alloc(12),
      authTag: Buffer.alloc(16),
      wrappedDek: Buffer.alloc(32),
      kekRef: 'k',
    });
    const codec: SecretCodec = {
      async create(key) {
        if (await repo.get(key)) return null;
        return repo.put(row(key, String(key.plaintext), 1));
      },
      async put(key) {
        const existing = await repo.get(key);
        const written = await repo.put(
          row(key, String(key.plaintext), (existing?.version ?? 0) + 1),
        );
        if (!written) throw new Error('conflict');
        return written;
      },
      async reveal(key) {
        const found = await repo.get(key);
        if (!found) throw new Error('no such secret');
        return found.ciphertext;
      },
      delete: (key) => repo.delete(key),
      list: (filter) => repo.listMetadata(filter),
    };
    const store = createKeyStore(h.db.prisma, codec);
    for (let round = 0; round < 5; round++) {
      const kid = `race-${round}`;
      const meta = {
        kid,
        purpose: 'as' as const,
        alg: 'ES256' as const,
        publicJwk: { kty: 'EC', kid },
        activeFrom: new Date(),
        retireAfter: new Date(Date.now() + 100_000),
      };
      const results = await Promise.allSettled([
        store.addSigningKey(meta, { d: 'one' }),
        store.addSigningKey(meta, { d: 'two' }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const winner = results[0]?.status === 'fulfilled' ? 'one' : 'two';
      expect(await store.loadSigningPrivateKey(kid)).toEqual({ d: winner });
    }
  });

  it('H5 a recorded release keeps the entry metadata and skill versions it was built from', async () => {
    type Item = { name: string; version: string; policy: 'available'; content: string };
    const entries = createCatalogEntryRepository(h.db.prisma);
    const versions = createCatalogVersionRepository(h.db.prisma);
    const addVersion = async (entryId: string, label: string, text: string) => {
      const version = await versions.create({
        entryId,
        label,
        serverSpec: {},
        installForm: {},
        createdBy: author,
      });
      await createCatalogFileStore(h.db.prisma).replace(version.id, [
        {
          path: 'SKILL.md',
          blobSha256: await createBlobStore(h.db.prisma).put(new TextEncoder().encode(text)),
          mode: 'file',
          classification: 'plain',
        },
      ]);
      await versions.publish(version.id);
      return version;
    };
    const mkEntry = async (slug: string, kind: 'skill' | 'plugin') => {
      const entry = await entries.create({
        slug,
        kind,
        displayName: `${slug} original`,
        description: 'd',
        createdBy: author,
      });
      await addVersion(entry.id, '1.0.0', `${slug} one`);
      return entry;
    };
    const skill = await mkEntry('pin-skill', 'skill');
    const plugin = await mkEntry('pin-plugin', 'plugin');
    const marketplaces = createMarketplaceRepository(h.db.prisma);
    const market = await marketplaces.create({
      slug: 'pins',
      displayName: 'Pins',
      audience: {},
      createdBy: author,
    });
    await marketplaces.replaceItems(market.id, [
      { catalogEntryId: plugin.id, policy: 'available' },
    ]);
    const store = createMarketplaceStore<Item>(h.db.prisma, {
      assemble: async (source) => {
        const loaded = await source.loadSkillFiles('pin-skill');
        const text = new TextDecoder().decode(loaded?.files[0]?.content);
        return {
          name: source.entry.slug,
          version: source.version.label,
          policy: 'available',
          content: `${source.entry.displayName} / ${text}`,
        };
      },
    });
    const releases = createReleaseStore(h.db.prisma);
    const [item] = await store.resolveItems(market.id);
    if (!item) throw new Error('nothing resolved');
    const record = {
      seq: 1,
      items: [{ name: item.name, version: item.version, policy: item.policy }],
      gitCommit: 'c'.repeat(40),
      claudeManifestSha256: 'a'.repeat(64),
      agentsManifestSha256: 'b'.repeat(64),
      archives: {},
      releaseTime: '2026-03-01T10:00:00.000Z',
      buildInputs: {
        host: 'mcp.example.com',
        marketplace: { slug: 'pins', displayName: 'Pins', ownerName: 'Bastion' },
      },
    };
    const { content: _content, name: _name, version: _version, ...ref } = item;
    await releases.insert(market.id, record, [ref], null);

    await addVersion(skill.id, '2.0.0', 'pin-skill two');
    await h.db.prisma.catalogEntry.update({
      where: { id: plugin.id },
      data: { displayName: 'renamed' },
    });

    expect((await releases.get(market.id, 1))?.buildInputs).toEqual(record.buildInputs);
    expect((await store.loadReleaseItems(market.id, 1)).map((i) => i.content)).toEqual([
      'pin-plugin original / pin-skill one',
    ]);
    expect((await store.resolveItems(market.id)).map((i) => i.content)).toEqual([
      'renamed / pin-skill two',
    ]);
  });
});

describe.skipIf(!dbEnabled())('MED-40 database edge cases', () => {
  const h = useTestDb();

  it.each([
    { op: 'co', attr: 'id', value: 'abc' },
    { op: 'sw', attr: 'id', value: 'abc' },
    { op: 'pr', attr: 'id' },
    { op: 'eq', attr: 'id', value: 'not-a-uuid' },
    { op: 'ne', attr: 'id', value: 'not-a-uuid' },
  ] as const)('answers the SCIM filter id $op without a server error', async (filter) => {
    const store = createScimStore(h.db.prisma, { conflictError: (m) => new Error(m) });
    await expect(
      store.listUsers({ filter: filter as never, startIndex: 1, count: 10 }),
    ).resolves.toHaveProperty('total');
  });

  it('rejects a cursor that holds no id as an invalid cursor', async () => {
    const cursor = Buffer.from(JSON.stringify(['abc'])).toString('base64url');
    await expect(createUserRepository(h.db.prisma).list({ cursor })).rejects.toThrow(/cursor/i);
    const calls = Buffer.from(JSON.stringify([1, 'abc'])).toString('base64url');
    await expect(createCallLogRepository(h.db.prisma).list({ cursor: calls })).rejects.toThrow(
      /cursor/i,
    );
  });

  it('creates a missing partition inside a transaction', async () => {
    for (const name of await listPartitions(h.db.prisma, 'distribution_events')) {
      await h.db.prisma.$executeRawUnsafe(`DROP TABLE "${name}"`);
    }
    await h.db.prisma.$transaction(async (tx) => {
      await withPartitionRetry(tx, 'distribution_events', () =>
        tx.distributionEvent.create({
          data: {
            id: newId(),
            ts: new Date(),
            marketplaceId: newId(),
            channel: 'git',
            action: 'fetch',
          },
        }),
      );
    });
    expect(await h.db.prisma.distributionEvent.count()).toBe(1);
  });

  it('cuts partitions at UTC midnight whatever the session time zone is', async () => {
    const bounds = await h.db.prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'Pacific/Auckland'`);
      await tx.$executeRawUnsafe(`SELECT bastion_ensure_partitions('call_log', 20)`);
      await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE 'UTC'`);
      return tx.$queryRawUnsafe<{ bound: string }[]>(
        `SELECT pg_get_expr(c.relpartbound, c.oid) AS bound FROM pg_inherits i
         JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'call_log'::regclass`,
      );
    });
    expect(bounds.length).toBeGreaterThan(15);
    for (const { bound } of bounds) expect(bound).toMatch(/FROM \('[0-9-]+ 00:00:00\+00'\)/);
  });

  it('lists a principal’s team installations team by team', async () => {
    const teams = createTeamRepository(h.db.prisma);
    const installations = createInstallationRepository(h.db.prisma);
    const first = await teams.create({ slug: 'alpha', displayName: 'A' });
    const second = await teams.create({ slug: 'beta', displayName: 'B' });
    const add = (teamId: string, slug: string) =>
      installations.create({
        ownerType: 'team',
        ownerId: teamId,
        personalSpec: {
          type: 'remote',
          transport: 'streamable-http',
          url: 'https://x.example/mcp',
          auth: { mode: 'none' },
        } as never,
        slug,
        displayName: slug,
      });
    await add(first.id, 'a1');
    await add(second.id, 'b1');
    await add(first.id, 'a2');
    const listed = await createRouterRepository(h.db.prisma).listForPrincipal({
      id: newId(),
      type: 'user',
      teamIds: [first.id, second.id],
    });
    expect(listed.map((i) => i.slug)).toEqual(['a1', 'a2', 'b1']);
  });
});
