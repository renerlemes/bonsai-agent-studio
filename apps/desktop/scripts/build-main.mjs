// Empacota o processo principal e o preload (CJS) com esbuild. Pacotes do workspace são incluídos no bundle.
import { build, context } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @type {import('esbuild').BuildOptions[]} */
export const targets = [
  { entryPoints: [path.join(root, 'src/main/index.ts')], outfile: path.join(root, 'dist/main/index.cjs') },
  { entryPoints: [path.join(root, 'src/preload/index.ts')], outfile: path.join(root, 'dist/preload/index.cjs') },
].map((t) => ({
  ...t,
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
}));

export async function watchAll(onRebuild) {
  const plugin = {
    name: 'notify',
    setup(b) {
      b.onEnd((r) => {
        if (r.errors.length === 0) onRebuild();
      });
    },
  };
  const ctxs = await Promise.all(targets.map((t) => context({ ...t, plugins: [plugin] })));
  await Promise.all(ctxs.map((c) => c.watch()));
  return ctxs;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await Promise.all(targets.map((t) => build(t)));
}
