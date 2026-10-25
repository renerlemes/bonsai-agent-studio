import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ProcessSupervisor } from '@agent-studio/agent-runtime';
import { FAKE_CODEX_SCRIPT, envWithPath, installFakeCli } from '@agent-studio/testing';
import { ADAPTERS, claudeAdapter, codexAdapter, composePrompt, detectAdapter, geminiAdapter, opencodeAdapter, runAgentProcess, type AgentEvent, type AgentInvocationRequest } from './index';

const tmp = mkdtempSync(path.join(os.tmpdir(), 'as-ad-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const req = (over: Partial<AgentInvocationRequest> = {}): AgentInvocationRequest => ({
  prompt: 'TAREFA: teste',
  cwd: tmp,
  model: null,
  permission: 'workspace_write',
  allowNetwork: false,
  isGitRepo: false,
  ...over,
});

const parseAll = (adapter: typeof codexAdapter, lines: string[]): AgentEvent[] => {
  const p = adapter.createParser();
  return lines.flatMap((l) => p.parseLine('stdout', l));
};

describe('invocações', () => {
  it('codex: prompt via stdin, sandbox e cd', () => {
    const inv = codexAdapter.buildInvocation(req({ model: 'gpt-x', permission: 'read_only' }));
    expect(inv.args).toEqual(['exec', '--json', '--color', 'never', '--sandbox', 'read-only', '--cd', tmp, '--model', 'gpt-x', '--skip-git-repo-check', '-']);
    expect(inv.stdin).toBe('TAREFA: teste');
    expect(codexAdapter.buildInvocation(req({ isGitRepo: true })).args).not.toContain('--skip-git-repo-check');
  });

  it('claude, gemini e opencode mapeiam permissões', () => {
    expect(claudeAdapter.buildInvocation(req()).args).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits']);
    expect(claudeAdapter.buildInvocation(req({ permission: 'read_only' })).args).not.toContain('--permission-mode');
    expect(geminiAdapter.buildInvocation(req({ permission: 'read_only' })).args).toContain('plan');
    const oc = opencodeAdapter.buildInvocation(req({ permission: 'read_only' }));
    expect(oc.args.at(-1)).toBe('TAREFA: teste');
    expect(JSON.parse(oc.env.OPENCODE_PERMISSION!)).toMatchObject({ edit: 'deny', bash: 'deny' });
  });

  it('todos os adapters declaram capacidades e documentação', () => {
    expect(ADAPTERS.map((a) => a.id)).toEqual(['codex-cli', 'claude-code', 'gemini-cli', 'opencode']);
    for (const a of ADAPTERS) expect(a.docsUrl).toMatch(/^https:\/\//);
  });
});

describe('parsers', () => {
  it('codex: amostra da documentação', () => {
    const events = parseAll(codexAdapter, [
      '{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}',
      '{"type":"turn.started"}',
      '{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","status":"in_progress"}}',
      '{"type":"item.completed","item":{"id":"item_3","type":"agent_message","text":"Repo contains docs, sdk, and examples directories."}}',
      '{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122,"reasoning_output_tokens":0}}',
      'texto livre',
    ]);
    expect(events.map((e) => e.kind)).toEqual(['session', 'tool_started', 'message', 'usage', 'log']);
    expect(parseAll(codexAdapter, ['{"type":"turn.failed","error":{"message":"x"}}'])[0]).toMatchObject({ kind: 'error', fatal: true });
  });

  it('claude: init, assistant com tool_use e result', () => {
    const events = parseAll(claudeAdapter, [
      '{"type":"system","subtype":"init","session_id":"s1","model":"claude-x"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Vou editar"},{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"src/a.ts"}}]}}',
      '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":false}]}}',
      '{"type":"result","subtype":"success","is_error":false,"result":"Pronto","session_id":"s1","total_cost_usd":0.01,"usage":{"input_tokens":1}}',
    ]);
    expect(events.map((e) => e.kind)).toEqual(['session', 'message', 'tool_started', 'file_change', 'tool_completed', 'final', 'usage']);
    expect(events.find((e) => e.kind === 'final')).toMatchObject({ text: 'Pronto', ok: true });
  });

  it('gemini: eventos stream-json e códigos de saída', () => {
    const events = parseAll(geminiAdapter, [
      '{"type":"init","session_id":"g1","model":"gemini-2.5-pro"}',
      '{"type":"message","role":"assistant","content":"Olá"}',
      '{"type":"tool_use","tool_name":"read_file","tool_id":"x"}',
      '{"type":"result","response":"Fim","stats":{}}',
    ]);
    expect(events.map((e) => e.kind)).toEqual(['session', 'message', 'tool_started', 'final', 'usage']);
    expect(geminiAdapter.interpretResult({ exitCode: 53, finalText: null, finalOk: null, fatalErrors: [] }).reason).toContain('turnos');
  });

  it('interpretação: exit 0 com erro fatal não é sucesso', () => {
    expect(codexAdapter.interpretResult({ exitCode: 0, finalText: 'x', finalOk: null, fatalErrors: ['falhou'] }).ok).toBe(false);
    expect(codexAdapter.interpretResult({ exitCode: 1, finalText: 'x', finalOk: true, fatalErrors: [] }).ok).toBe(false);
    expect(codexAdapter.interpretResult({ exitCode: 0, finalText: 'x', finalOk: null, fatalErrors: [] }).ok).toBe(true);
  });
});

describe('prompt', () => {
  it('compõe instruções, skills e tarefa', () => {
    const p = composePrompt({ agentName: 'Dev', role: 'backend', instructions: 'Seja breve', skills: [{ name: 'Testes', version: 2, contentMd: '# Escreva testes' }], task: 'Corrigir bug' });
    expect(p).toContain('Você é o agente "Dev" (backend).');
    expect(p).toContain('## Skill: Testes (v2)');
    expect(p.indexOf('## Tarefa')).toBeGreaterThan(p.indexOf('## Skill'));
  });
});

describe('execução com dublê do Codex (formato JSONL documentado)', () => {
  const bin = path.join(tmp, 'bin');
  installFakeCli(bin, 'codex', FAKE_CODEX_SCRIPT);
  const env = envWithPath(bin);
  const sup = new ProcessSupervisor(2);

  it('detecta instalação, versão e autenticação', async () => {
    const status = await detectAdapter(codexAdapter, sup, { env, cwd: tmp });
    expect(status.installed).toBe(true);
    expect(status.version).toContain('fake');
    expect(status.auth).toBe('authenticated');
    const unauth = await detectAdapter(codexAdapter, sup, { env: { ...env, FAKE_CODEX_AUTH_EXIT: '1' }, cwd: tmp });
    expect(unauth.auth).toBe('unauthenticated');
    expect(unauth.guidance.join(' ')).toContain('codex login');
  });

  it('reporta ausência da CLI', async () => {
    const status = await detectAdapter(codexAdapter, sup, { env: envWithPath(path.join(tmp, 'vazio'), { PATH: '' }), cwd: tmp });
    expect(status.installed).toBe(false);
    expect(status.guidance[0]).toContain('Instale');
  });

  it('executa, captura eventos, arquivos alterados e sucesso', async () => {
    const events: AgentEvent[] = [];
    const r = await runAgentProcess(codexAdapter, req({ prompt: 'TAREFA: criar WRITE_FILE:novo.txt' }), sup, { baseEnv: env, onEvent: (e) => events.push(e) });
    expect(r.process.exitCode).toBe(0);
    expect(r.interpretation.ok).toBe(true);
    expect(r.sessionId).toBe('fake-thread-0001');
    expect(r.filesChanged).toEqual(['novo.txt']);
    expect(existsSync(path.join(tmp, 'novo.txt'))).toBe(true);
    expect(r.finalText).toContain('TAREFA: criar');
    expect(events.some((e) => e.kind === 'log' && e.stream === 'stderr' && e.text.includes('sandbox=workspace-write'))).toBe(true);
  });

  it('falha quando a CLI reporta turn.failed', async () => {
    const r = await runAgentProcess(codexAdapter, req({ prompt: 'FAIL' }), sup, { baseEnv: env });
    expect(r.interpretation.ok).toBe(false);
    expect(r.process.exitCode).toBe(1);
  });

  it('exit 0 com evento de erro não é tratado como sucesso', async () => {
    const r = await runAgentProcess(codexAdapter, req({ prompt: 'EXIT0_WITH_ERROR' }), sup, { baseEnv: env });
    expect(r.process.exitCode).toBe(0);
    expect(r.interpretation.ok).toBe(false);
  });

  it('timeout encerra o processo', async () => {
    const r = await runAgentProcess(codexAdapter, req({ prompt: 'SLEEP' }), sup, { baseEnv: env, timeoutMs: 1500 });
    expect(r.process.state).toBe('timed_out');
    expect(r.interpretation.ok).toBe(false);
  });
});
