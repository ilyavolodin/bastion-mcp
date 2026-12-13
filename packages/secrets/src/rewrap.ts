import type { KmsProvider, SecretRepository, WrappedDekRow } from './types';

export type RewrapResult = { rewrapped: number; failed: string[]; lastId: string | undefined };

const MAX_ROW_ATTEMPTS = 3;

/**
 * Re-wraps one row's data key, reading it again when a write replaced it meanwhile. True when this call moved it
 * to the current key.
 */
const rewrapRow = async (
  repo: SecretRepository,
  kms: KmsProvider,
  first: WrappedDekRow,
  signal: AbortSignal | undefined,
): Promise<boolean> => {
  let row: WrappedDekRow | null = first;
  for (let attempt = 0; attempt < MAX_ROW_ATTEMPTS; attempt++) {
    if (!row || row.kekRef === kms.kekRef) return false;
    const dek = await kms.unwrap(row.wrappedDek, row.kekRef, signal);
    try {
      const wrapped = await kms.wrap(dek, signal);
      if (await repo.updateWrappedDek(row.id, wrapped, kms.kekRef, row)) return true;
    } finally {
      dek.fill(0);
    }
    row = await repo.getWrappedDek(row.id);
  }
  throw new Error('secret kept changing during the rewrap');
};

/**
 * 22.3 KEK rotation: re-wraps one batch of DEKs that are not under the current `kek_ref`.
 * Ciphertexts, IVs and tags are never read or written. A row that fails is reported, not fatal;
 * an aborted signal stops the batch.
 */
export const rewrapBatch = async (
  repo: SecretRepository,
  kms: KmsProvider,
  options: { batchSize?: number; afterId?: string; signal?: AbortSignal } = {},
): Promise<RewrapResult> => {
  const rows = await repo.listWrappedDeksNotUnder(
    kms.kekRef,
    options.batchSize ?? 100,
    options.afterId,
  );
  let rewrapped = 0;
  const failed: string[] = [];
  for (const row of rows) {
    options.signal?.throwIfAborted();
    try {
      if (await rewrapRow(repo, kms, row, options.signal)) rewrapped += 1;
    } catch {
      options.signal?.throwIfAborted();
      failed.push(row.id);
    }
  }
  return { rewrapped, failed, lastId: rows.at(-1)?.id };
};

/** Runs batches until no rows remain under an old KEK. Failed rows are skipped and returned. */
export const rewrapAll = async (
  repo: SecretRepository,
  kms: KmsProvider,
  options: { batchSize?: number; signal?: AbortSignal } = {},
): Promise<{ rewrapped: number; failed: string[] }> => {
  const batchSize = options.batchSize ?? 100;
  let rewrapped = 0;
  const failed: string[] = [];
  let afterId: string | undefined;
  for (;;) {
    options.signal?.throwIfAborted();
    const result = await rewrapBatch(repo, kms, {
      batchSize,
      ...(afterId === undefined ? {} : { afterId }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    rewrapped += result.rewrapped;
    failed.push(...result.failed);
    if (result.lastId === undefined) break;
    afterId = result.lastId;
  }
  return { rewrapped, failed };
};
