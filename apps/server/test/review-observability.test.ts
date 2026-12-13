/** Regression tests for the combined code review (review-fixes.md), finding HIGH-22. */
import { encodeCursor } from '@bastion-mcp/db';
import { describe, expect, it } from 'vitest';
import { createAuditReader, createCallReader } from '../src/adapters/api/observability';

/** Any query reaching the database here would be an unvalidated value on its way to a cast. */
const reached = () => {
  throw new Error('reached the database');
};
const deps = {
  prisma: {
    $queryRaw: reached,
    auditEvent: { findMany: reached },
    teamMembership: { findMany: async () => [] },
  },
  repos: {},
} as never;

const BAD = { httpStatus: 400 };
const cursor = (...values: (string | number)[]) => encodeCursor(values);

describe('HIGH-22 malformed ids and cursors are the caller’s error', () => {
  it.each([{ teamId: 'abc' }, { userId: "1' or 1" }])('statistics filtered by %j', async (q) => {
    await expect(createCallReader(deps).callStats(q as never)).rejects.toMatchObject(BAD);
  });

  it.each([cursor('soon', 'x'), cursor(1, 'x'), 'not-base64-json'])(
    'a findings cursor of %s',
    async (value) => {
      await expect(
        createCallReader(deps).findings({ limit: 10, cursor: value } as never),
      ).rejects.toMatchObject(BAD);
    },
  );

  it.each([cursor('abc'), cursor(''), cursor(-1.5)])('an audit cursor of %s', async (value) => {
    await expect(
      createAuditReader(deps).list({
        limit: 10,
        teamId: '00000000-0000-7000-8000-000000000001',
        cursor: value,
      } as never),
    ).rejects.toMatchObject(BAD);
  });
});
