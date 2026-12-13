/** Regression tests for the combined code review (review-fixes.md): MED-43 (server part). */
import { describe, expect, it } from 'vitest';
import { createVersionTestPort } from '../src/adapters/version-test';
import { insertRows } from '../src/backup/backup';
import type { Infra } from '../src/infra';

describe('MED-43 restore inserts every column the rows carry', () => {
  it('not only those of the first row', async () => {
    const statements: string[] = [];
    const tx = {
      $queryRawUnsafe: async () => [{ column_name: 'id' }, { column_name: 'note' }],
      $executeRawUnsafe: async (sql: string) => {
        statements.push(sql);
        return 1;
      },
    };
    await insertRows(tx as never, 't', [{ id: 1 }, { id: 2, note: 'kept' }], 'replace');
    expect(statements[0]).toContain('"note"');
  });
});

describe('MED-43 the version test', () => {
  it('starts one run for two concurrent requests, and survives a lost progress event', async () => {
    let stored: unknown = null;
    const infra = {
      db: {
        prisma: {
          catalogEntry: { findUnique: async () => ({ id: 'e', kind: 'skill' }) },
          catalogVersion: {
            findUnique: async () => ({ id: 'v', entryId: 'e', testResult: stored, label: '1' }),
          },
        },
      },
      clock: { now: () => Date.now() },
      repos: {
        catalogVersions: {
          setTestResult: async (_id: string, run: unknown) => {
            stored = run;
          },
        },
      },
    } as unknown as Infra;
    const deps = {
      events: {
        publish: async () => {
          throw new Error('bus down');
        },
      },
    };
    const unhandled: unknown[] = [];
    const record = (error: unknown) => unhandled.push(error);
    process.on('unhandledRejection', record);
    try {
      const port = createVersionTestPort(infra, deps as never);
      const input = { entryId: 'e', versionId: 'v', requestedBy: 'u' };
      const [first, second] = await Promise.all([port.start(input), port.start(input)]);
      expect(second.id).toBe(first.id);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', record);
    }
  });
});
