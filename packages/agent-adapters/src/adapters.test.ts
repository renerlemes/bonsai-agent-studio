import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ProcessSupervisor, type ProcessResult, type SpawnSpec } from '@agent-studio/agent-runtime';
import { FAKE_CODEX_SCRIPT, envWithPath, installFakeCli } from '@agent-studio/testing';
import { ADAPTERS, claudeAdapter, claudeNativeInstallArgs, claudeUserPathArgs, codexAdapter, composePrompt, detectAdapter, geminiAdapter, loginWithCli, manageClaudeNative, manageNpmPackage, npmGlobalArgs, opencodeAdapter, runAgentProcess, type AgentEvent, type AgentInvocationRequest } from './index';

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
    const withMcp = codexAdapter.buildInvocation(req({
      mcpServers: [{ name: 'Railway', transport: 'http', command: '', args: [], env: {}, url: 'https://mcp.railway.com', headers: { 'X-Trace': 'abc' }, bearerToken: 'segredo-railway' }],
    }));
    expect(withMcp.args).toContain('mcp_servers.agent_studio_railway.url="https://mcp.railway.com"');
    expect(withMcp.args).toContain('mcp_servers.agent_studio_railway.bearer_token_env_var="AGENT_STUDIO_MCP_0_BEARER"');
    expect(withMcp.args.join(' ')).not.toContain('segredo-railway');
    expect(withMcp.env.AGENT_STUDIO_MCP_0_BEARER).toBe('segredo-railway');
    expect(withMcp.env.AGENT_STUDIO_MCP_0_HDR_0).toBe('abc');
    expect(inv.stdin).toBe('TAREFA: teste');
    expect(codexAdapter.buildInvocation(req({ isGitRepo: true })).args).not.toContain('--skip-git-repo-check');
    expect(codexAdapter.buildInvocation(req({ isGitRepo: true, skipGitRepoCheck: true })).args).toContain('--skip-git-repo-check');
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
    const p = composePrompt({ agentName: 'Dev', role: 'backend', instructions: 'Seja breve', skills: [{ name: 'Testes', contentMd: '# Escreva testes' }], task: 'Corrigir bug' });
    expect(p).toContain('Você é o agente "Dev" (backend).');
    expect(p).toContain('## Skill: Testes');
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
    expect(status.manageable).toBe(true);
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

describe('instalação npm', () => {
  const bin = path.join(tmp, 'npm-bin');
  const log = path.join(tmp, 'npm-log.txt');
  const script = path.join(tmp, 'fake-npm.mjs');
  writeFileSync(
    script,
    [
      "import { writeFileSync } from 'node:fs';",
      'const dest = process.env.FAKE_NPM_LOG;',
      "if (dest) writeFileSync(dest, process.argv.slice(2).join(' '));",
      "if (process.env.FAKE_NPM_CODE === '1') {",
      "  console.error('pacote recusado');",
      '  process.exit(1);',
      '}',
      'process.exit(0);',
      '',
    ].join('\n'),
  );
  installFakeCli(bin, 'npm', script);
  const sup = new ProcessSupervisor(2);

  it('monta o argv documentado e não aceita nome solto', () => {
    expect(npmGlobalArgs('install', '@openai/codex')).toEqual(['install', '-g', '@openai/codex']);
    expect(npmGlobalArgs('remove', '@google/gemini-cli')).toEqual(['uninstall', '-g', '@google/gemini-cli']);
    expect(() => npmGlobalArgs('install', 'pacote; rm -rf')).toThrow(/inválido/);
    expect(codexAdapter.npmPackage).toBe('@openai/codex');
    expect(geminiAdapter.npmPackage).toBe('@google/gemini-cli');
    expect(claudeAdapter.npmPackage).toBeNull();
    expect(claudeAdapter.nativeInstall).toBe('claude-code');
    expect(opencodeAdapter.npmPackage).toBeNull();
    expect(opencodeAdapter.nativeInstall).toBeNull();
  });

  it('instala e remove chamando só o npm falso, sem shell', async () => {
    const env = { ...envWithPath(bin), FAKE_NPM_LOG: log, FAKE_NPM_CODE: '0' };
    const installed = await manageNpmPackage(codexAdapter, 'install', sup, { env, cwd: tmp });
    expect(installed).toEqual({ ok: true, message: 'Codex CLI instalado.' });
    expect(readFileSync(log, 'utf8')).toBe('install -g @openai/codex');

    const removed = await manageNpmPackage(geminiAdapter, 'remove', sup, { env, cwd: tmp });
    expect(removed.ok).toBe(true);
    expect(readFileSync(log, 'utf8')).toBe('uninstall -g @google/gemini-cli');
  });

  it('devolve o erro do npm e recusa CLI sem pacote registrado', async () => {
    const env = { ...envWithPath(bin), FAKE_NPM_LOG: log, FAKE_NPM_CODE: '1' };
    const failed = await manageNpmPackage(codexAdapter, 'install', sup, { env, cwd: tmp });
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain('pacote recusado');

    const blocked = await manageNpmPackage(opencodeAdapter, 'install', sup, { env, cwd: tmp });
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toContain('documentação oficial');

    const missing = await manageNpmPackage(codexAdapter, 'remove', sup, { env: envWithPath(path.join(tmp, 'sem-npm'), { PATH: '' }), cwd: tmp });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain('npm não encontrado');
  });

  it('instala o Claude Code com o comando do quickstart e remove só a instalação nativa', async () => {
    const args = claudeNativeInstallArgs();
    expect(args.slice(0, 4)).toEqual(['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command']);
    expect(args[4]).toContain('Import-Module Microsoft.PowerShell.Utility');
    expect(args[4]).toContain('irm https://claude.ai/install.ps1 | iex');
    const pathArgs = claudeUserPathArgs('C:\\Users\\Rener\\.local\\bin');
    expect(pathArgs.slice(0, 4)).toEqual(['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command']);
    expect(pathArgs[4]).toContain("[Environment]::SetEnvironmentVariable('Path'");
    expect(pathArgs[4]).toContain('C:\\Users\\Rener\\.local\\bin');
    const home = path.join(tmp, 'claude-home');
    const exe = path.join(home, '.local', 'bin', 'claude.exe');
    const data = path.join(home, '.local', 'share', 'claude', 'versions', 'x');
    const config = path.join(home, '.claude', 'settings.json');
    mkdirSync(path.dirname(exe), { recursive: true });
    mkdirSync(path.dirname(data), { recursive: true });
    mkdirSync(path.dirname(config), { recursive: true });
    writeFileSync(exe, '');
    writeFileSync(data, '');
    writeFileSync(config, '{}');

    // O Defender (Trojan:Win32/Command.A!ml) bloqueia o CreateProcess quando a linha de comando
    // traz o quickstart oficial. O teste confere os argumentos sem iniciar o processo.
    const supervisor = new (class extends ProcessSupervisor {
      spec: SpawnSpec | null = null;
      override async run(spec: SpawnSpec): Promise<ProcessResult> {
        this.spec = spec;
        return {
          id: 'claude-install-test',
          state: 'exited',
          exitCode: 0,
          signal: null,
          durationMs: 0,
          stdoutBytes: 0,
          stderrBytes: 0,
          outputTruncated: false,
          error: null,
          reason: null,
        };
      }
    })(1);
    const installed = await manageClaudeNative('install', supervisor, { cwd: tmp, home });
    expect(installed.ok).toBe(true);
    expect(installed.message).toBe('Claude Code instalado. Abra um terminal novo para usar o comando claude.');
    expect(supervisor.spec?.executable).toBe('powershell');
    expect(supervisor.spec?.args).toEqual(args);
    expect(installed.executablePath).toBe(path.resolve(exe));

    const removed = await manageClaudeNative('remove', new ProcessSupervisor(2), { home });
    expect(removed.ok).toBe(true);
    expect(existsSync(exe)).toBe(false);
    expect(existsSync(path.join(home, '.local', 'share', 'claude'))).toBe(false);
    expect(readFileSync(config, 'utf8')).toBe('{}');
  });

  it('inicia o login do Codex e do Claude só com o comando documentado', async () => {
    expect(codexAdapter.loginArgs).toEqual(['login']);
    expect(claudeAdapter.loginArgs).toEqual(['auth', 'login']);
    const script = path.join(tmp, 'fake-login.mjs');
    const log = path.join(tmp, 'login-log.txt');
    writeFileSync(
      script,
      "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.FAKE_LOGIN_LOG, process.argv.slice(2).join(' '));\nconsole.log('Abra https://auth.openai.com/codex/device');\nprocess.exit(0);\n",
    );
    const bin = path.join(tmp, 'login-bin');
    installFakeCli(bin, 'codex', script);
    installFakeCli(bin, 'claude', script);
    const lines: string[] = [];
    const result = await loginWithCli(codexAdapter, 'codex', new ProcessSupervisor(1), {
      env: { ...envWithPath(bin), FAKE_LOGIN_LOG: log },
      cwd: tmp,
      onLine: (line) => lines.push(line),
    });
    expect(result.ok).toBe(true);
    expect(readFileSync(log, 'utf8')).toBe('login');
    expect(lines.join(' ')).toContain('https://auth.openai.com/codex/device');
    const claude = await loginWithCli(claudeAdapter, 'claude', new ProcessSupervisor(1), {
      env: { ...envWithPath(bin), FAKE_LOGIN_LOG: log },
      cwd: tmp,
    });
    expect(claude.ok).toBe(true);
    expect(readFileSync(log, 'utf8')).toBe('auth login');
    const blocked = await loginWithCli(opencodeAdapter, 'opencode', new ProcessSupervisor(1), { cwd: tmp });
    expect(blocked.ok).toBe(false);
  });
});
