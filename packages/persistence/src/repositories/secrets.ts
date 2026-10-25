import { randomUUID } from 'node:crypto';
import { nowIso, type Sql } from '../sql';

export interface DecryptedSecret {
  plain: string;
  /** A chave do SO foi rotacionada ou mudou de nível de segurança; o texto deve ser cifrado de novo. */
  shouldReEncrypt: boolean;
}

/** Cifra provida pelo SO (ex.: Electron safeStorage → DPAPI no Windows, Keychain no macOS). */
export interface SecretCipher {
  isAvailable(): Promise<boolean>;
  encrypt(plain: string): Promise<Uint8Array>;
  decrypt(cipher: Uint8Array): Promise<DecryptedSecret>;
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

  async isAvailable(): Promise<boolean> {
    return this.cipher ? this.cipher.isAvailable() : false;
  }

  private async requireCipher(): Promise<SecretCipher> {
    if (!this.cipher || !(await this.cipher.isAvailable())) throw new SecretStorageUnavailableError();
    return this.cipher;
  }

  private write(ref: string, ciphertext: Uint8Array): void {
    this.sql.run(
      `INSERT INTO secrets (ref, ciphertext, created_at) VALUES (?, ?, ?)
       ON CONFLICT (ref) DO UPDATE SET ciphertext = excluded.ciphertext, created_at = excluded.created_at`,
      ref,
      ciphertext,
      nowIso(),
    );
  }

  async put(plain: string, ref: string = randomUUID()): Promise<string> {
    const cipher = await this.requireCipher();
    this.write(ref, await cipher.encrypt(plain));
    return ref;
  }

  async get(ref: string): Promise<string | null> {
    const cipher = await this.requireCipher();
    const r = this.sql.get<{ ciphertext: Uint8Array }>('SELECT ciphertext FROM secrets WHERE ref = ?', ref);
    if (!r) return null;
    const { plain, shouldReEncrypt } = await cipher.decrypt(r.ciphertext);
    if (shouldReEncrypt) this.write(ref, await cipher.encrypt(plain));
    return plain;
  }

  delete(ref: string): void {
    this.sql.run('DELETE FROM secrets WHERE ref = ?', ref);
  }
}
