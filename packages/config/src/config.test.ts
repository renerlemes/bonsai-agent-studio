import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SecurityPolicySchema, ProjectSettingsSchema } from '@agent-studio/contracts';
import { effectiveAgentPermission, loadProjectFileConfig, resolveEffectiveSecurity } from './index';

const global = SecurityPolicySchema.parse({ allowedExecutables: ['git', 'npm'], maxAgentPermission: 'workspace_write', maxConcurrentProcesses: 4 });

describe('precedência de configuração', () => {
  it('projeto só pode restringir a política global', () => {
    const file = ProjectSettingsSchema.parse({
      security: { allowedExecutables: ['git', 'curl'], maxAgentPermission: 'full_access', allowCommandNodes: true, maxConcurrentProcesses: 8 },
    });
    const local = ProjectSettingsSchema.parse({ security: { sensitiveCommandPatterns: ['npm install'], maxConcurrentProcesses: 2 } });
    const { policy, ignored } = resolveEffectiveSecurity(global, file, local);
    expect(policy.allowedExecutables).toEqual(['git']);
    expect(policy.maxAgentPermission).toBe('workspace_write');
    expect(policy.maxConcurrentProcesses).toBe(2);
    expect(policy.sensitiveCommandPatterns).toContain('npm install');
    expect(policy.sensitiveCommandPatterns).toContain('git push');
    expect(ignored.length).toBeGreaterThanOrEqual(3);
  });

  it('desabilitar comandos no projeto prevalece; habilitar não sobrepõe o global', () => {
    const off = SecurityPolicySchema.parse({ allowCommandNodes: false });
    const tryOn = ProjectSettingsSchema.parse({ security: { allowCommandNodes: true } });
    expect(resolveEffectiveSecurity(off, tryOn, null).policy.allowCommandNodes).toBe(false);
    const turnOff = ProjectSettingsSchema.parse({ security: { allowCommandNodes: false } });
    expect(resolveEffectiveSecurity(global, null, turnOff).policy.allowCommandNodes).toBe(false);
  });

  it('permissão efetiva do agente é limitada pela política', () => {
    expect(effectiveAgentPermission('full_access', global)).toBe('workspace_write');
    expect(effectiveAgentPermission('read_only', global)).toBe('read_only');
  });

  it('lê e valida o arquivo de configuração do projeto', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'as-cfg-'));
    try {
      expect(loadProjectFileConfig(dir).settings).toBeNull();
      mkdirSync(path.join(dir, '.agent-studio'));
      writeFileSync(path.join(dir, '.agent-studio', 'config.json'), JSON.stringify({ security: { maxAgentPermission: 'read_only' } }));
      expect(loadProjectFileConfig(dir).settings?.security.maxAgentPermission).toBe('read_only');
      writeFileSync(path.join(dir, '.agent-studio', 'config.json'), '{ inválido');
      const bad = loadProjectFileConfig(dir);
      expect(bad.settings).toBeNull();
      expect(bad.error).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
