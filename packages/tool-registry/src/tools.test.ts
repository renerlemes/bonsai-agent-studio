import { describe, expect, it } from 'vitest';
import { SecurityPolicySchema } from '@agent-studio/contracts';
import { evaluateCommand, executableBaseName, getTool } from './index';

const policy = SecurityPolicySchema.parse({});

describe('evaluateCommand', () => {
  it('permite executáveis da allowlist', () => {
    const d = evaluateCommand(policy, { executable: 'git', args: ['status'], cwd: '.' });
    expect(d).toMatchObject({ allowed: true, requiresApproval: false });
  });

  it('exige aprovação para comandos sensíveis', () => {
    const d = evaluateCommand(policy, { executable: 'git.exe', args: ['push', 'origin', 'main'], cwd: '.' });
    expect(d.allowed).toBe(true);
    expect(d.requiresApproval).toBe(true);
    expect(d.reasons[0]).toContain('git push');
  });

  it('bloqueia executáveis fora da allowlist e metacaracteres de shell', () => {
    expect(evaluateCommand(policy, { executable: 'powershell', args: ['-c', 'x'], cwd: '.' }).allowed).toBe(false);
    expect(evaluateCommand(policy, { executable: 'git && calc', args: [], cwd: '.' }).allowed).toBe(false);
  });

  it('respeita a desativação de nós de comando', () => {
    const off = SecurityPolicySchema.parse({ allowCommandNodes: false });
    expect(evaluateCommand(off, { executable: 'git', args: [], cwd: '.' }).allowed).toBe(false);
  });

  it('catálogo e nomes base', () => {
    expect(getTool('fs.write')?.requires).toBe('workspace_write');
    expect(executableBaseName('C:\\x\\NPM.CMD')).toBe('npm');
  });
});
