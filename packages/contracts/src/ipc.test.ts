import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS, IPC_EVENT_NAMES, ipcContract, type IpcEventName, GlobalSettingsSchema, RUN_TRANSITIONS, TERMINAL_RUN_STATUSES } from './index';

describe('contrato IPC', () => {
  it('IPC_CHANNELS corresponde às chaves do contrato', () => {
    expect([...IPC_CHANNELS].sort()).toEqual(Object.keys(ipcContract).sort());
  });

  it('nomes de eventos são consistentes', () => {
    const names: readonly IpcEventName[] = IPC_EVENT_NAMES;
    expect(names).toContain('run.event');
  });

  it('entradas vazias aceitam undefined', () => {
    expect(ipcContract['projects.list'].parse(undefined)).toEqual({});
    expect(() => ipcContract['projects.create'].parse({ name: '' })).toThrow();
  });
});

describe('configurações e estados', () => {
  it('configurações globais têm padrões seguros', () => {
    const s = GlobalSettingsSchema.parse({});
    expect(s.security.redactSecretsInLogs).toBe(true);
    expect(s.security.maxAgentPermission).toBe('workspace_write');
    expect(s.theme).toBe('dark');
    expect(s.showProjectTopMenu).toBe(false);
  });

  it('estados terminais não têm transições de saída', () => {
    for (const status of TERMINAL_RUN_STATUSES) {
      expect(RUN_TRANSITIONS[status]).toEqual([]);
    }
  });
});
