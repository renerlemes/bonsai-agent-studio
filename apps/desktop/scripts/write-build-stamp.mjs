import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'build-stamp.json');
// BUILD_DATE vem do workflow, para a data do instalador coincidir com a da release.
const builtAt = process.env.BUILD_DATE || new Date().toISOString();
writeFileSync(file, JSON.stringify({ id: randomUUID(), builtAt }) + '\n');
