#!/usr/bin/env node
// DUBLÊ DE TESTE — não é o Codex CLI real.
// Emula o formato JSONL documentado de `codex exec --json` para testes automatizados do Bonsai Agent Studio.
// Palavras-chave no prompt controlam o comportamento:
//   WRITE_FILE:<nome>  cria o arquivo no diretório --cd e emite file_change
//   FAIL               emite turn.failed e sai com código 1
//   SLEEP              fica bloqueado (para testar timeout/cancelamento)
//   EXIT0_WITH_ERROR   emite evento "error" mas sai com código 0
//   UNTRUSTED          sem --skip-git-repo-check, imprime a recusa do Codex e sai com código 1
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const out = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');

if (args[0] === '--version') {
  console.log('codex-cli 0.0.0-fake (dublê de teste)');
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  const code = Number(process.env.FAKE_CODEX_AUTH_EXIT ?? '0');
  console.log(code === 0 ? 'Logged in (fake)' : 'Not logged in');
  process.exit(code);
}
if (args[0] !== 'exec' || args[args.length - 1] !== '-') {
  console.error('fake-codex: uso esperado: exec ... -');
  process.exit(2);
}
const cdIndex = args.indexOf('--cd');
const cwd = cdIndex >= 0 ? args[cdIndex + 1] : process.cwd();
const profileArg = args.find((arg, index) => args[index - 1] === '-c' && arg.startsWith('default_permissions='));
const profile = profileArg?.slice('default_permissions='.length).replaceAll('"', '') ?? '';
const sandbox = profile === ':read-only' ? 'read-only' : profile === ':danger-full-access' ? 'danger-full-access' : args[args.indexOf('--sandbox') + 1];

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', async () => {
  if (prompt.includes('UNTRUSTED') && !args.includes('--skip-git-repo-check')) {
    console.error('Not inside a trusted directory and --skip-git-repo-check was not specified.');
    process.exit(1);
  }
  out({ type: 'thread.started', thread_id: 'fake-thread-0001' });
  out({ type: 'turn.started' });
  console.error(`fake-codex: sandbox=${sandbox} cwd=${cwd}`);
  out({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: 'git status', status: 'in_progress' } });
  out({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: 'git status', aggregated_output: 'ok', exit_code: 0, status: 'completed' } });

  if (prompt.includes('SLEEP')) {
    setInterval(() => {}, 1000);
    return;
  }
  const write = prompt.match(/WRITE_FILE:([\w.-]+)/);
  if (write) {
    if (sandbox === 'read-only') {
      out({ type: 'item.completed', item: { id: 'item_2', type: 'error', message: 'sandbox read-only: escrita negada' } });
    } else {
      writeFileSync(path.join(cwd, write[1]), `criado pelo dublê de teste\n`);
      out({ type: 'item.completed', item: { id: 'item_2', type: 'file_change', changes: [{ path: write[1], kind: 'add' }], status: 'completed' } });
    }
  }
  if (prompt.includes('FAIL')) {
    out({ type: 'turn.failed', error: { message: 'falha simulada' } });
    process.exit(1);
  }
  if (prompt.includes('EXIT0_WITH_ERROR')) {
    out({ type: 'error', message: 'erro reportado com exit 0' });
    process.exit(0);
  }
  const firstLine = prompt.split('\n').find((l) => l.includes('TAREFA:')) ?? 'sem marcador';
  out({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: `Concluído (${firstLine.trim()})` } });
  out({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
  process.exit(0);
});
