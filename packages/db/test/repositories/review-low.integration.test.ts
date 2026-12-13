/** Regression tests for the combined code review (review-fixes.md): LOW-14, INFO-03. */
import { newId } from '@bastion-mcp/core';
import { describe, expect, it } from 'vitest';
import {
  createCatalogEntryRepository,
  createCatalogVersionRepository,
  createOrgSettingsRepository,
} from '../../src/repositories';
import { dbEnabled, useTestDb } from '../helpers/db';

const author = newId();

describe.skipIf(!dbEnabled())('low findings', () => {
  const h = useTestDb();

  it('LOW-14 reads a setting and its ETag from one read', async () => {
    let reads = 0;
    const read = async <T>(value: T): Promise<T> => {
      reads += 1;
      return value;
    };
    const repo = createOrgSettingsRepository({
      $queryRaw: () => undefined,
      orgSetting: { findMany: () => read([]), findUnique: () => read(null) },
    } as never);
    await repo.getWithEtag('tokens');
    expect(reads).toBe(1);
  });

  it('LOW-14 audits what a draft update changed', async () => {
    const entry = await createCatalogEntryRepository(h.db.prisma).create({
      slug: 'audited',
      kind: 'skill',
      displayName: 'A',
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
    await versions.update(version.id, { changelog: 'second' }, {
      actorType: 'user',
      actorId: author,
    } as never);
    const event = await h.db.prisma.auditEvent.findFirstOrThrow({
      where: { action: 'catalog.version.update', targetId: version.id },
    });
    const diff = event.diff as { before: unknown; after: unknown };
    expect(diff.before).not.toEqual(diff.after);
  });
});
