import { createContext, useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { NODE_META, type StudioNode } from './graph';

export const DeleteNodeContext = createContext<{ editing: boolean; deleteNode(id: string): void }>({
  editing: false,
  deleteNode: () => {},
});

function summary(data: StudioNode['data']): string {
  const c = data.config;
  const str = (k: string) => (typeof c[k] === 'string' ? (c[k] as string) : '');
  switch (data.nodeType) {
    case 'agent':
      return str('agentId') ? 'agente configurado' : 'selecione um agente';
    case 'command':
      return [str('executable'), ...(Array.isArray(c.args) ? (c.args as string[]) : [])].join(' ').trim() || 'defina o executável';
    case 'condition':
      return str('left') ? `${str('left')} ${str('operator')} ${String(c.right ?? '')}` : 'defina a condição';
    case 'approval':
      return str('message');
    default:
      return NODE_META[data.nodeType].description;
  }
}

export function StudioNodeView({ id, data, selected }: NodeProps<StudioNode>) {
  const { editing, deleteNode } = useContext(DeleteNodeContext);
  const meta = NODE_META[data.nodeType];
  const errors = data.issues.filter((i) => i.severity === 'error').length;
  const warnings = data.issues.length - errors;
  return (
    <div className={`wf-node wf-${data.nodeType} ${selected ? 'selected' : ''} ${data.running ? 'is-running' : ''} ${errors ? 'has-error' : warnings ? 'has-warning' : ''}`} title={data.issues.map((i) => i.message).join('\n')}>
      {data.nodeType !== 'task_input' ? <Handle type="target" position={Position.Left} /> : null}
      {editing ? (
        <button
          type="button"
          className="task-icon danger wf-node-delete nodrag nopan"
          aria-label="Excluir nó"
          title="Excluir"
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            deleteNode(id);
          }}
        >
          <TrashIcon />
        </button>
      ) : null}
      <div className="wf-node-head">
        <span className="wf-icon">{meta.icon}</span>
        <span className="wf-title ellipsis">{data.label || meta.label}</span>
        {errors ? <span className="wf-flag error">{errors}</span> : warnings ? <span className="wf-flag warning">{warnings}</span> : null}
      </div>
      <div className="wf-node-body ellipsis">{summary(data)}</div>
      {data.nodeType === 'condition' ? (
        <>
          <Handle id="true" type="source" position={Position.Right} style={{ top: '35%' }} className="handle-true" />
          <Handle id="false" type="source" position={Position.Right} style={{ top: '75%' }} className="handle-false" />
          <span className="wf-handle-label" style={{ top: '35%' }}>
            sim
          </span>
          <span className="wf-handle-label" style={{ top: '75%' }}>
            não
          </span>
        </>
      ) : data.nodeType !== 'output' ? (
        <Handle type="source" position={Position.Right} />
      ) : null}
    </div>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.2 4.2h9.6M6.2 4.2V2.8h3.6v1.4M4.2 4.2l.6 9h6.4l.6-9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
