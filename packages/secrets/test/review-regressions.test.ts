/** Regression tests for the combined code review (review-fixes.md). Each name carries the finding id. */
import { describe, expect, it, vi } from 'vitest';
import {
  CachingKmsProvider,
  createGcpClient,
  redactSecrets,
  rewrapBatch,
  SecretVault,
} from '../src';
import { decryptSecret, encryptSecret } from '../src/envelope';
import { FakeClock, FakeKms, MemoryRepo } from './helpers';

const key = { scope: 'org', ownerId: null, name: 'api' } as const;

/** Lets a test hold the next call of a method until it releases it. */
const gate = () => {
  let open = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { held, open };
};

describe('H1 rewrapping against concurrent writes', () => {
  it('does not overwrite the data key of a value written while the KMS was busy', async () => {
    const old = new FakeKms('fake:v1');
    const repo = new MemoryRepo();
    await new SecretVault(old, repo).put({ ...key, plaintext: 'first' });

    const next = new FakeKms('fake:v2', old.mask);
    const { held, open } = gate();
    const wrap = next.wrap.bind(next);
    let blocked = true;
    next.wrap = async (dek) => {
      if (blocked) {
        blocked = false;
        await held;
      }
      return wrap(dek);
    };
    const rewrapping = rewrapBatch(repo, next);
    await vi.waitFor(() => expect(blocked).toBe(false));
    await new SecretVault(old, repo).put({ ...key, plaintext: 'second' });
    open();
    await rewrapping;

    expect((await new SecretVault(next, repo).reveal(key)).toString()).toBe('second');
    expect((await repo.get(key))?.kekRef).toBe('fake:v2');
  });
});

describe('HIGH-31c concurrent writes of one secret', () => {
  it('gives each write its own revision', async () => {
    const repo = new MemoryRepo();
    const vault = new SecretVault(new FakeKms(), repo);
    await vault.put({ ...key, plaintext: 'v1' });
    const results = await Promise.all([
      vault.put({ ...key, plaintext: 'a' }),
      vault.put({ ...key, plaintext: 'b' }),
    ]);
    expect(results.map((r) => r.version).sort()).toEqual([2, 3]);
  });

  it('create leaves an existing secret alone', async () => {
    const vault = new SecretVault(new FakeKms(), new MemoryRepo());
    expect(await vault.create({ ...key, plaintext: 'mine' })).not.toBeNull();
    expect(await vault.create({ ...key, plaintext: 'theirs' })).toBeNull();
    expect((await vault.reveal(key)).toString()).toBe('mine');
  });
});

describe('MED-14 data keys are wiped', () => {
  it('after decrypting', async () => {
    const kms = new FakeKms();
    const sealed = await encryptSecret(kms, { ...key, version: 1, plaintext: 'x' });
    let dek: Buffer | undefined;
    await decryptSecret(
      {
        unwrap: async (w, ref) => {
          dek = await kms.unwrap(w, ref);
          return dek;
        },
      },
      { ...key, version: 1, ...sealed },
    );
    expect(dek?.every((byte) => byte === 0)).toBe(true);
  });

  it('when the cache drops an entry', async () => {
    const clock = new FakeClock();
    const cache = new CachingKmsProvider(new FakeKms(), { clock, ttlMs: 10, maxKeys: 1 });
    const entries = (cache as unknown as { entries: Map<string, { dek: Buffer }> }).entries;
    const cached = () => [...entries.values()][0]?.dek as Buffer;
    await cache.unwrap(Buffer.alloc(32, 1), 'fake:v1');
    const evicted = cached();
    await cache.unwrap(Buffer.alloc(32, 2), 'fake:v1');
    expect(evicted.every((byte) => byte === 0)).toBe(true);
    const expired = cached();
    clock.advance(11);
    await cache.unwrap(Buffer.alloc(32, 2), 'fake:v1');
    expect(expired.every((byte) => byte === 0)).toBe(true);
  });
});

describe('MED-40 secrets', () => {
  it('a rewrap stops when its signal aborts instead of reporting every row failed', async () => {
    const repo = new MemoryRepo();
    await new SecretVault(new FakeKms('fake:v1'), repo).put({ ...key, plaintext: 'x' });
    const abort = new AbortController();
    const next = new FakeKms('fake:v2');
    next.unwrap = async () => {
      abort.abort(new Error('shutting down'));
      throw abort.signal.reason;
    };
    await expect(rewrapBatch(repo, next, { signal: abort.signal })).rejects.toThrow(
      'shutting down',
    );
  });

  it('the GCP client takes the configured timeout', async () => {
    const encrypt = vi.fn(async (..._args: unknown[]) => [{ ciphertext: Buffer.from('c') }]);
    const client = createGcpClient(
      async () => ({
        KeyManagementServiceClient: class {
          encrypt = encrypt;
        },
      }),
      1234,
    );
    await client.encrypt('k', Buffer.from('p'), new AbortController().signal);
    expect(encrypt.mock.calls[0]?.[1]).toMatchObject({ timeout: 1234 });
  });

  it('masks the longest of two overlapping secrets', () => {
    expect(redactSecrets('value abcd1234', ['abcd', 'abcd1234'])).toBe('value [REDACTED]');
  });
});
