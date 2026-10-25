import { useEffect, useState } from 'react';
import type { GlobalSettings, PermissionMode } from '@agent-studio/contracts';
import { call } from '../api';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, ErrorBanner, Field, InfoBanner, Loading, PageHeader } from '../ui';

const lines = (s: string): string[] =>
  s
    .split(/\r?\n|,/)
    .map((x) => x.trim())
    .filter(Boolean);

export const applyTheme = (theme: GlobalSettings['theme']): void => {
  document.documentElement.dataset.theme = theme;
};

export function SettingsPage() {
  const settings = useAsync(() => call('settings.get', {}), []);
  const info = useAsync(() => call('app.info', {}), []);
  const adapters = useAsync(() => call('adapters.status', {}), []);
  const action = useAction();
  const [draft, setDraft] = useState<GlobalSettings | null>(null);
  const [execs, setExecs] = useState('');
  const [patterns, setPatterns] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!settings.data) return;
    setDraft(settings.data);
    setExecs(settings.data.security.allowedExecutables.join('\n'));
    setPatterns(settings.data.security.sensitiveCommandPatterns.join('\n'));
  }, [settings.data]);

  if (!draft) {
    return (
      <div className="page">
        <PageHeader title="Configurações" />
        <ErrorBanner message={settings.error} />
        <Loading />
      </div>
    );
  }
  const sec = draft.security;
  const update = (patch: Partial<GlobalSettings>) => {
    setSaved(false);
    setDraft({ ...draft, ...patch });
  };
  const updateSec = (patch: Partial<GlobalSettings['security']>) => update({ security: { ...sec, ...patch } });

  const save = () =>
    action.run(async () => {
      const result = await call('settings.save', {
        ...draft,
        security: { ...sec, allowedExecutables: lines(execs), sensitiveCommandPatterns: lines(patterns) },
      });
      setDraft(result);
      applyTheme(result.theme);
      setSaved(true);
    });

  return (
    <div className="page">
      <PageHeader
        title="Configurações"
        subtitle="Configuração global, persistida no banco SQLite local."
        actions={
          <>
            {saved ? <Badge tone="success">salvo</Badge> : null}
            <Button variant="primary" onClick={() => void save()} disabled={action.busy}>
              Salvar configurações
            </Button>
          </>
        }
      />
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="grid cols-2">
        <section className="card stack">
          <h2>Geral</h2>
          <Field label="Tema">
            <select value={draft.theme} onChange={(e) => update({ theme: e.target.value as GlobalSettings['theme'] })}>
              <option value="dark">Escuro</option>
              <option value="light">Claro</option>
            </select>
          </Field>
          <Field label="Adapter padrão para novos agentes">
            <select value={draft.defaultAdapterId} onChange={(e) => update({ defaultAdapterId: e.target.value })}>
              {adapters.data?.map((a) => (
                <option key={a.adapterId} value={a.adapterId}>
                  {a.displayName}
                </option>
              ))}
            </select>
          </Field>
          <h3>Executáveis das CLIs</h3>
          <p className="muted small">Opcional. Caminho completo do executável quando ele não está no PATH.</p>
          {adapters.data?.map((a) => (
            <Field key={a.adapterId} label={a.displayName}>
              <input
                className="mono"
                value={draft.adapterExecutables[a.adapterId] ?? ''}
                placeholder="detectar pelo PATH"
                onChange={(e) => {
                  const next = { ...draft.adapterExecutables };
                  if (e.target.value.trim()) next[a.adapterId] = e.target.value.trim();
                  else delete next[a.adapterId];
                  update({ adapterExecutables: next });
                }}
              />
            </Field>
          ))}
        </section>

        <section className="card stack">
          <h2>Segurança global</h2>
          <InfoBanner>Projetos e arquivos de configuração do repositório só podem tornar esta política mais restritiva, nunca removê-la.</InfoBanner>
          <Field label="Permissão máxima de agentes">
            <select value={sec.maxAgentPermission} onChange={(e) => updateSec({ maxAgentPermission: e.target.value as PermissionMode })}>
              <option value="read_only">Somente leitura</option>
              <option value="workspace_write">Escrita no workspace</option>
              <option value="full_access">Acesso total (sem sandbox)</option>
            </select>
          </Field>
          <label className="check">
            <input type="checkbox" checked={sec.allowCommandNodes} onChange={(e) => updateSec({ allowCommandNodes: e.target.checked })} />
            Permitir nós de comando em workflows
          </label>
          <Field label="Executáveis permitidos em nós de comando" hint="Um por linha. Nome base sem extensão (ex.: git, pnpm). Sempre executados sem shell.">
            <textarea className="mono" rows={5} value={execs} onChange={(e) => (setSaved(false), setExecs(e.target.value))} />
          </Field>
          <Field label="Padrões de comandos sensíveis (exigem aprovação)" hint="Um por linha; comparação por substring sem diferenciar maiúsculas.">
            <textarea className="mono" rows={6} value={patterns} onChange={(e) => (setSaved(false), setPatterns(e.target.value))} />
          </Field>
          <div className="grid cols-2">
            <Field label="Execuções simultâneas">
              <input type="number" min={1} max={16} value={sec.maxConcurrentRuns} onChange={(e) => updateSec({ maxConcurrentRuns: Math.min(16, Math.max(1, Number(e.target.value) || 1)) })} />
            </Field>
            <Field label="Processos simultâneos">
              <input
                type="number"
                min={1}
                max={32}
                value={sec.maxConcurrentProcesses}
                onChange={(e) => updateSec({ maxConcurrentProcesses: Math.min(32, Math.max(1, Number(e.target.value) || 1)) })}
              />
            </Field>
          </div>
          <label className="check">
            <input type="checkbox" checked disabled />
            Redigir segredos nos logs (sempre ativo)
          </label>
        </section>

        <section className="card stack">
          <h2>Limites do isolamento</h2>
          <ul className="small">
            <li>O diretório do projeto não é uma sandbox completa. Agentes rodam com o seu usuário do sistema operacional.</li>
            <li>O isolamento de arquivos e rede de um agente depende da sandbox oferecida pela própria CLI (ex.: modos de sandbox do Codex).</li>
            <li>Nós de comando nunca usam shell, aceitam apenas executáveis da allowlist e têm o diretório restrito ao projeto.</li>
            <li>Variáveis de ambiente com aparência de segredo são removidas dos processos filhos, exceto as necessárias para a CLI autenticar.</li>
          </ul>
        </section>

        <section className="card stack">
          <h2>Sobre</h2>
          {info.data ? (
            <dl className="kv">
              <dt>Versão</dt>
              <dd>{info.data.version}</dd>
              <dt>Electron / Chrome / Node</dt>
              <dd className="mono small">
                {info.data.electron} / {info.data.chrome} / {info.data.node}
              </dd>
              <dt>Plataforma</dt>
              <dd className="mono small">{info.data.platform}</dd>
              <dt>SQLite</dt>
              <dd className="mono small">{info.data.sqliteVersion}</dd>
              <dt>Banco de dados</dt>
              <dd className="mono small">{info.data.databasePath}</dd>
              <dt>Armazenamento seguro</dt>
              <dd>{info.data.secureStorageAvailable ? <Badge tone="success">disponível</Badge> : <Badge tone="danger">indisponível</Badge>}</dd>
            </dl>
          ) : (
            <Loading />
          )}
        </section>
      </div>
    </div>
  );
}
