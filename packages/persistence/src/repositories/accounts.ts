import type { AccountAuth, AssistantAccount } from '@bonsai-agent-studio/contracts';
import { ConflictError, NotFoundError, nowIso, type Sql } from '../sql';

function toAccount(r: Record<string, unknown>): AssistantAccount {
  const auth = r.auth === 'authenticated' || r.auth === 'unauthenticated' ? r.auth : 'unknown';
  return {
    id: String(r.id),
    adapterId: String(r.adapter_id),
    name: String(r.name),
    homePath: String(r.home_path),
    auth,
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** Contas de uma CLI. O token fica na pasta da conta, não nesta linha. */
export class AccountsRepository {
  constructor(private readonly sql: Sql) {}

  list(adapterId?: string): AssistantAccount[] {
    const rows = adapterId
      ? this.sql.all('SELECT * FROM assistant_accounts WHERE adapter_id = ? ORDER BY name COLLATE NOCASE', adapterId)
      : this.sql.all('SELECT * FROM assistant_accounts ORDER BY adapter_id, name COLLATE NOCASE');
    return rows.map(toAccount);
  }

  find(id: string): AssistantAccount | null {
    const row = this.sql.get('SELECT * FROM assistant_accounts WHERE id = ?', id);
    return row ? toAccount(row) : null;
  }

  get(id: string): AssistantAccount {
    const account = this.find(id);
    if (!account) throw new NotFoundError('Conta', id);
    return account;
  }

  /** Cria a linha. A pasta já existe no `homePath`, com o mesmo `id`. */
  create(input: { id: string; adapterId: string; name: string; homePath: string }): AssistantAccount {
    const name = input.name.trim();
    this.assertNameFree(input.adapterId, name, null);
    const now = nowIso();
    this.sql.run(
      `INSERT INTO assistant_accounts (id, adapter_id, name, home_path, auth, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'unknown', ?, ?)`,
      input.id,
      input.adapterId,
      name,
      input.homePath,
      now,
      now,
    );
    return this.get(input.id);
  }

  rename(id: string, name: string): AssistantAccount {
    const current = this.get(id);
    const next = name.trim();
    this.assertNameFree(current.adapterId, next, id);
    this.sql.run('UPDATE assistant_accounts SET name = ?, updated_at = ? WHERE id = ?', next, nowIso(), id);
    return this.get(id);
  }

  setAuth(id: string, auth: AccountAuth): AssistantAccount {
    this.get(id);
    this.sql.run('UPDATE assistant_accounts SET auth = ?, updated_at = ? WHERE id = ?', auth, nowIso(), id);
    return this.get(id);
  }

  delete(id: string): boolean {
    return this.sql.run('DELETE FROM assistant_accounts WHERE id = ?', id).changes > 0;
  }

  private assertNameFree(adapterId: string, name: string, exceptId: string | null): void {
    const taken = this.sql.get<{ id: string }>(
      'SELECT id FROM assistant_accounts WHERE adapter_id = ? AND name = ? COLLATE NOCASE AND id IS NOT ?',
      adapterId,
      name,
      exceptId ?? '',
    );
    if (taken) throw new ConflictError('Já existe uma conta com esse nome neste assistente.');
  }
}
