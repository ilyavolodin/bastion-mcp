/** Regression tests for the combined code review (review-fixes.md), finding HIGH-21. */

import { createCipheriv, randomBytes, scryptSync } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { BackupFileError, openBackup, readBackupHeader } from '../src/backup/sealed-file';

const PASS = 'correct horse battery staple';

const header = (over: Record<string, unknown> = {}) => ({
  format: 1,
  kdf: 'scrypt',
  n: 2 ** 14,
  r: 8,
  p: 1,
  salt: randomBytes(16).toString('base64'),
  iv: randomBytes(12).toString('base64'),
  createdAt: '2026-01-01T00:00:00.000Z',
  migration: null,
  ...over,
});

const framed = (json: unknown, body = randomBytes(32)): Buffer => {
  const bytes = Buffer.from(JSON.stringify(json));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([Buffer.from('BSTNBK01'), length, bytes, body]);
};

/** A file that authenticates, whose sealed content is `plain`. */
const sealed = (plain: Buffer): Buffer => {
  const h = header();
  const aad = framed(h, Buffer.alloc(0));
  const key = scryptSync(PASS, Buffer.from(h.salt, 'base64'), 32, { N: h.n, r: h.r, p: h.p });
  const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(h.iv, 'base64'));
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([aad, body, cipher.getAuthTag()]);
};

describe('HIGH-21 backup files are validated', () => {
  it.each([
    { n: 3 },
    { n: -(2 ** 14) },
    { n: 'many' },
    { r: 0 },
    { p: 0 },
    { n: 2 ** 20, r: 16 },
    { salt: 'AA==' },
    { iv: 'AA==' },
    { createdAt: 5 },
  ])('rejects a header with %j', (over) => {
    expect(() => readBackupHeader(framed(header(over)))).toThrow(BackupFileError);
  });

  it('rejects a header that is not an object', () => {
    expect(() => readBackupHeader(framed(null))).toThrow(BackupFileError);
  });

  it.each([Buffer.from('not gzip'), gzipSync('not json')])(
    'reports unreadable content as a damaged backup',
    async (plain) => {
      await expect(openBackup(sealed(plain), PASS)).rejects.toThrow(BackupFileError);
    },
  );
});
