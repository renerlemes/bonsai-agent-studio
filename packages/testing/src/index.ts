import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
export const FAKE_CODEX_SCRIPT = path.join(FIXTURES_DIR, 'fake-codex.mjs');

/**
 * Cria um executável `name` em `binDir` que delega para um script Node.
 * No Windows gera um shim .cmd no formato do npm (exercita a resolução de shims sem shell).
 */
export function installFakeCli(binDir: string, name: string, script: string): string {
  mkdirSync(binDir, { recursive: true });
  if (process.platform === 'win32') {
    const file = path.join(binDir, `${name}.cmd`);
    writeFileSync(file, `@ECHO off\r\nSETLOCAL\r\nSET "_prog=node"\r\n"%_prog%" "${script}" %*\r\n`);
    return file;
  }
  const file = path.join(binDir, name);
  writeFileSync(file, `#!/bin/sh\nexec node "${script}" "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}

/** Cópia do ambiente com `binDir` no início do PATH (normaliza variações de caixa do Windows). */
export function envWithPath(binDir: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  let current = '';
  for (const [k, v] of Object.entries(base)) {
    if (k.toUpperCase() === 'PATH') current = v ?? '';
    else env[k] = v;
  }
  env.PATH = `${binDir}${path.delimiter}${current}`;
  return env;
}
