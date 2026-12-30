import { GlobalSettingsSchema, type GlobalSettings } from '@bonsai-agent-studio/contracts';
import { json, nowIso, type Sql } from '../sql';

export class SettingsRepository {
  constructor(private readonly sql: Sql) {}

  getGlobal(): GlobalSettings {
    const r = this.sql.get<{ value_json: string }>("SELECT value_json FROM settings WHERE key = 'global'");
    const parsed = GlobalSettingsSchema.safeParse(json(r?.value_json, {}));
    return parsed.success ? parsed.data : GlobalSettingsSchema.parse({});
  }

  saveGlobal(settings: GlobalSettings): GlobalSettings {
    const data = GlobalSettingsSchema.parse(settings);
    this.sql.run(
      `INSERT INTO settings (key, value_json, updated_at) VALUES ('global', ?, ?)
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      JSON.stringify(data),
      nowIso(),
    );
    return data;
  }
}
