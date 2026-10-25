import { useEffect, useState } from 'react';
import type { SaveTaskInput, Task, TaskSource, TaskStatus } from '@agent-studio/contracts';
import { call } from '../api';
import { useApp } from '../app-context';
import { useAction, useAsync } from '../hooks';
import { Badge, Button, Empty, ErrorBanner, Field, InfoBanner, Loading, PageHeader, confirmAction, formatDate, type Tone } from '../ui';

export const TASK_STATUS: { id: TaskStatus; label: string; tone: Tone }[] = [
  { id: 'todo', label: 'A fazer', tone: 'neutral' },
  { id: 'in_progress', label: 'Em andamento', tone: 'info' },
  { id: 'in_review', label: 'Em revisão', tone: 'warn' },
  { id: 'done', label: 'Concluída', tone: 'success' },
  { id: 'blocked', label: 'Bloqueada', tone: 'danger' },
  { id: 'cancelled', label: 'Cancelada', tone: 'neutral' },
];
const SOURCES: { id: TaskSource; label: string }[] = [
  { id: 'local', label: 'Local' },
  { id: 'azure_devops', label: 'Azure DevOps' },
  { id: 'linear', label: 'Linear' },
  { id: 'jira', label: 'Jira' },
];
const statusInfo = (s: TaskStatus) => TASK_STATUS.find((x) => x.id === s) ?? TASK_STATUS[0]!;
const sourceLabel = (s: TaskSource) => SOURCES.find((x) => x.id === s)?.label ?? s;

export function TasksPage() {
  const { target } = useApp();
  const [source, setSource] = useState<TaskSource | ''>('');
  const [status, setStatus] = useState<TaskStatus | ''>('');
  const [search, setSearch] = useState('');
  const [onlyCurrent, setOnlyCurrent] = useState(false);
  const { currentProject } = useApp();
  const [selectedId, setSelectedId] = useState<string | null>(target.id ?? null);
  const [creating, setCreating] = useState(false);

  const tasks = useAsync(
    () =>
      call('tasks.list', {
        source: source || undefined,
        status: status || undefined,
        search: search.trim() || undefined,
        projectId: onlyCurrent && currentProject ? currentProject.id : undefined,
      }),
    [source, status, search, onlyCurrent, currentProject?.id],
  );
  const selected = tasks.data?.find((t) => t.id === selectedId) ?? null;

  return (
    <div className="page">
      <PageHeader
        title="Central de tarefas"
        subtitle="Tarefas locais e importadas (Azure DevOps, Linear, Jira) em um modelo único."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setCreating(true);
              setSelectedId(null);
            }}
          >
            Nova tarefa local
          </Button>
        }
      />
      <div className="toolbar">
        <input placeholder="Buscar por título, descrição ou chave…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select value={source} onChange={(e) => setSource(e.target.value as TaskSource | '')} aria-label="Origem">
          <option value="">Todas as origens</option>
          {SOURCES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value as TaskStatus | '')} aria-label="Status">
          <option value="">Todos os status</option>
          {TASK_STATUS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" checked={onlyCurrent} disabled={!currentProject} onChange={(e) => setOnlyCurrent(e.target.checked)} />
          Somente projeto atual
        </label>
      </div>
      <ErrorBanner message={tasks.error} />
      <div className="split">
        <section className="card list-pane">
          {tasks.loading && !tasks.data ? <Loading /> : null}
          {tasks.data && tasks.data.length === 0 ? (
            <Empty title="Nenhuma tarefa encontrada">Crie uma tarefa local ou importe tarefas em Integrações.</Empty>
          ) : null}
          <ul className="select-list">
            {tasks.data?.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  className={`select-item ${t.id === selectedId ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedId(t.id);
                    setCreating(false);
                  }}
                >
                  <span className="row between">
                    <strong className="ellipsis">
                      {t.externalKey ? <span className="mono muted">{t.externalKey} </span> : null}
                      {t.title}
                    </strong>
                    <Badge tone={statusInfo(t.status).tone}>{statusInfo(t.status).label}</Badge>
                  </span>
                  <span className="muted small">
                    {sourceLabel(t.source)}
                    {t.assignee ? ` · ${t.assignee}` : ''} · {formatDate(t.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <section className="detail-pane">
          {creating ? (
            <TaskEditor
              task={null}
              onSaved={(t) => {
                setCreating(false);
                setSelectedId(t.id);
                tasks.reload();
              }}
            />
          ) : selected ? (
            <TaskDetail key={selected.id} task={selected} onChanged={tasks.reload} onDeleted={() => (setSelectedId(null), tasks.reload())} />
          ) : (
            <Empty title="Selecione uma tarefa" />
          )}
        </section>
      </div>
    </div>
  );
}

function TaskEditor({ task, onSaved }: { task: Task | null; onSaved(t: Task): void }) {
  const { currentProject } = useApp();
  const action = useAction();
  const [form, setForm] = useState<SaveTaskInput>({
    id: task?.id,
    title: task?.title ?? '',
    description: task?.description ?? '',
    acceptanceCriteria: task?.acceptanceCriteria ?? '',
    status: task?.status ?? 'todo',
    priority: task?.priority ?? null,
    labels: task?.labels ?? [],
    projectId: task?.projectId ?? currentProject?.id ?? null,
    workflowId: task?.workflowId ?? null,
  });
  const [labels, setLabels] = useState((task?.labels ?? []).join(', '));
  const save = () =>
    action.run(async () => {
      const saved = await call('tasks.save', {
        ...form,
        labels: labels
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      });
      onSaved(saved);
    });
  return (
    <div className="card stack">
      <h2>{task ? 'Editar tarefa' : 'Nova tarefa local'}</h2>
      <Field label="Título">
        <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} maxLength={500} />
      </Field>
      <Field label="Descrição">
        <textarea rows={6} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </Field>
      <Field label="Critérios de aceite">
        <textarea rows={4} value={form.acceptanceCriteria} onChange={(e) => setForm({ ...form, acceptanceCriteria: e.target.value })} />
      </Field>
      <div className="grid cols-3">
        <Field label="Status">
          <select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as TaskStatus })}>
            {TASK_STATUS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Prioridade">
          <input value={form.priority ?? ''} onChange={(e) => setForm({ ...form, priority: e.target.value || null })} placeholder="opcional" />
        </Field>
        <Field label="Etiquetas" hint="Separadas por vírgula">
          <input value={labels} onChange={(e) => setLabels(e.target.value)} />
        </Field>
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div>
        <Button variant="primary" onClick={() => void save()} disabled={action.busy || !form.title.trim()}>
          Salvar
        </Button>
      </div>
    </div>
  );
}

function TaskDetail({ task, onChanged, onDeleted }: { task: Task; onChanged(): void; onDeleted(): void }) {
  const { projects, currentProject, navigate } = useApp();
  const workflows = useAsync(() => call('workflows.list', {}), []);
  const action = useAction();
  const [editing, setEditing] = useState(false);
  const [projectId, setProjectId] = useState<string>(task.projectId ?? currentProject?.id ?? '');
  const [workflowId, setWorkflowId] = useState<string>(task.workflowId ?? '');

  useEffect(() => {
    if (!workflowId && workflows.data?.[0]) setWorkflowId(workflows.data[0].id);
  }, [workflows.data, workflowId]);

  if (editing && task.source === 'local') {
    return (
      <TaskEditor
        task={task}
        onSaved={() => {
          setEditing(false);
          onChanged();
        }}
      />
    );
  }

  const setStatus = (status: TaskStatus) =>
    action.run(async () => {
      await call('tasks.save', { ...task, status });
      onChanged();
    });

  const link = () =>
    action.run(async () => {
      await call('tasks.link', { id: task.id, projectId: projectId || null, workflowId: workflowId || null });
      onChanged();
    });

  const start = () =>
    action.run(async () => {
      if (!projectId || !workflowId) throw new Error('Selecione projeto e workflow.');
      await call('tasks.link', { id: task.id, projectId, workflowId });
      const run = await call('runs.start', { workflowId, projectId, taskId: task.id });
      navigate({ page: 'runs', id: run.id });
    });

  const remove = () => {
    if (!confirmAction(`Excluir a tarefa “${task.title}”?`)) return;
    void action.run(async () => {
      await call('tasks.delete', { id: task.id });
      onDeleted();
    });
  };

  return (
    <div className="card stack">
      <div className="row between">
        <div>
          <h2>
            {task.externalKey ? <span className="mono muted">{task.externalKey} </span> : null}
            {task.title}
          </h2>
          <div className="row gap small">
            <Badge>{sourceLabel(task.source)}</Badge>
            {task.externalState ? <Badge title="Estado na plataforma de origem">origem: {task.externalState}</Badge> : null}
            {task.priority ? <Badge>prioridade: {task.priority}</Badge> : null}
            {task.assignee ? <Badge>{task.assignee}</Badge> : null}
            {task.labels.map((l) => (
              <Badge key={l} tone="info">
                {l}
              </Badge>
            ))}
          </div>
        </div>
        <div className="row gap">
          {task.url ? (
            <a className="btn btn-ghost" href={task.url} target="_blank" rel="noreferrer">
              Abrir na origem
            </a>
          ) : null}
          {task.source === 'local' ? (
            <>
              <Button onClick={() => setEditing(true)}>Editar</Button>
              <Button variant="danger" onClick={remove}>
                Excluir
              </Button>
            </>
          ) : null}
        </div>
      </div>
      {task.source !== 'local' ? (
        <InfoBanner>Tarefa importada (somente leitura). Alterações de status ficam apenas no Agent Studio; nada é enviado à plataforma de origem.</InfoBanner>
      ) : null}
      <Field label="Status interno">
        <select value={task.status} onChange={(e) => void setStatus(e.target.value as TaskStatus)} disabled={action.busy}>
          {TASK_STATUS.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
      </Field>
      <div>
        <h3>Descrição</h3>
        <pre className="prose">{task.description || '—'}</pre>
      </div>
      {task.acceptanceCriteria ? (
        <div>
          <h3>Critérios de aceite</h3>
          <pre className="prose">{task.acceptanceCriteria}</pre>
        </div>
      ) : null}
      <div className="card inset stack">
        <h3>Executar com um workflow</h3>
        <div className="grid cols-2">
          <Field label="Projeto">
            <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">— selecione —</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Workflow">
            <select value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
              <option value="">— selecione —</option>
              {workflows.data?.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} (v{w.currentVersion})
                </option>
              ))}
            </select>
          </Field>
        </div>
        {workflows.data && workflows.data.length === 0 ? <InfoBanner tone="warn">Nenhum workflow. Crie um em Workflows ou instale um template.</InfoBanner> : null}
        <div className="row gap">
          <Button onClick={() => void link()} disabled={action.busy}>
            Salvar vínculo
          </Button>
          <Button variant="primary" onClick={() => void start()} disabled={action.busy || !projectId || !workflowId}>
            Iniciar execução
          </Button>
        </div>
      </div>
      <ErrorBanner message={action.error} onClose={action.clear} />
      <div className="muted small">
        Criada em {formatDate(task.createdAt)} · atualizada em {formatDate(task.updatedAt)}
      </div>
    </div>
  );
}
