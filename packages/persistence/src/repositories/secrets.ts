import { randomUUID } from 'node:crypto';
import { nowIso, type Sql } from '../sql';

/** Cifra provida pelo SO (ex.: Electron safeStorage → DPAPI no Windows, Keychain no macOS). */
export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Uint8Array;
  decrypt(cipher: Uint8Array): string;
}

export class SecretStorageUnavailableError extends Error {
  readonly code = 'SECURE_STORAGE_UNAVAILABLE';
  constructor() {
    super('Armazenamento seguro de credenciais do sistema operacional indisponível. O segredo não foi salvo.');
    this.name = 'SecretStorageUnavailableError';
  }
}

/** Guarda apenas texto cifrado. Nunca persiste segredos em texto simples. */
export class SecretStore {
  constructor(
    private readonly sql: Sql,
    private readonly cipher: SecretCipher | null,
  ) {}

  isAvailable(): boolean {
    return this.cipher?.isAvailable() ?? false;
  }

  put(plain: string, ref: string = randomUUID()): string {
    if (!this.cipher || !this.cipher.isAvailable()) throw new SecretStorageUnavailableError();
    const ciphertext = this.cipher.encrypt(plain);
    this.sql.run(
      `INSERT INTO secrets (ref, ciphertext, created_at) VALUES (?, ?, ?)
       ON CONFLICT (ref) DO UPDATE SET ciphertext = excluded.ciphertext, created_at = excluded.created_at`,
      ref,
      ciphertext,
      nowIso(),
    );
    return ref;
  }

  get(ref: string): string | null {
    if (!this.cipher || !this.cipher.isAvailable()) throw new SecretStorageUnavailableError();
    const r = this.sql.get<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets WHERE ref = ?', ref);
    return r ? this.cipher.decrypt(r.ciphertext) : null;
  }

  delete(ref: string): void {
    this.sql.run('DELETE FROM secrets WHERE ref = ?', ref);
  }
}
