import { newId } from '@bastion-mcp/core';
import { decryptSecret, encryptSecret } from './envelope';
import { SecretConflictError, SecretNotFoundError } from './errors';
import type {
  KmsProvider,
  SecretKey,
  SecretMetadata,
  SecretRepository,
  SecretScope,
} from './types';

/** Concurrent writers of one secret are rare; a writer that loses this often is not going to win. */
const MAX_WRITE_ATTEMPTS = 5;

/**
 * Composes a KMS and a repository. The only method returning a value is `reveal` (for internal
 * callers such as the credential broker); `list` and `put` return metadata only (14, 22.3).
 */
export class SecretVault {
  constructor(
    private readonly kms: KmsProvider,
    private readonly repo: SecretRepository,
  ) {}

  /** Creates the secret or replaces its value, bumping `version`. */
  async put(
    key: SecretKey & { plaintext: Buffer | string },
    signal?: AbortSignal,
  ): Promise<SecretMetadata> {
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const existing = await this.repo.get(key);
      const written = await this.write(
        key,
        existing?.id ?? newId(),
        (existing?.version ?? 0) + 1,
        signal,
      );
      if (written) return written;
    }
    throw new SecretConflictError();
  }

  /** Writes the secret only when it does not exist yet; null when it does. */
  async create(
    key: SecretKey & { plaintext: Buffer | string },
    signal?: AbortSignal,
  ): Promise<SecretMetadata | null> {
    if (await this.repo.get(key)) return null;
    return this.write(key, newId(), 1, signal);
  }

  private async write(
    key: SecretKey & { plaintext: Buffer | string },
    id: string,
    version: number,
    signal: AbortSignal | undefined,
  ): Promise<SecretMetadata | null> {
    const sealed = await encryptSecret(
      this.kms,
      { scope: key.scope, ownerId: key.ownerId, name: key.name, version, plaintext: key.plaintext },
      signal,
    );
    return this.repo.put({
      id,
      scope: key.scope,
      ownerId: key.ownerId,
      name: key.name,
      version,
      ...sealed,
    });
  }

  /** Internal use only: returns the decrypted value. */
  async reveal(key: SecretKey, signal?: AbortSignal): Promise<Buffer> {
    const record = await this.repo.get(key);
    if (!record) throw new SecretNotFoundError();
    return decryptSecret(this.kms, record, signal);
  }

  async revealString(key: SecretKey, signal?: AbortSignal): Promise<string> {
    return (await this.reveal(key, signal)).toString('utf8');
  }

  async has(key: SecretKey): Promise<boolean> {
    return (await this.repo.get(key)) !== null;
  }

  delete(key: SecretKey): Promise<boolean> {
    return this.repo.delete(key);
  }

  /** Names and metadata only. Strips anything extra a repository might return. */
  async list(filter: { scope: SecretScope; ownerId: string | null }): Promise<SecretMetadata[]> {
    const rows = await this.repo.listMetadata(filter);
    return rows.map((r) => ({
      id: r.id,
      scope: r.scope,
      ownerId: r.ownerId,
      name: r.name,
      version: r.version,
      kekRef: r.kekRef,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }
}
