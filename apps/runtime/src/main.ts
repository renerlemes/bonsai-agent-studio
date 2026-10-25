import { createInterface } from 'node:readline/promises';
import { runCli } from './cli';

const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

void runCli(process.argv.slice(2), {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  env: process.env,
  ask: interactive
    ? async (question) => {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          const answer = await rl.question(question);
          return /^(s|sim|y|yes)$/i.test(answer.trim());
        } finally {
          rl.close();
        }
      }
    : null,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
