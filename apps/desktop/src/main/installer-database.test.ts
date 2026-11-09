import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBuildStamp, resetDatabaseForNewBuild } from './installer-database';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'as-db-'));
  dirs.push(dir);
  return dir;
}

describe('resetDatabaseForNewBuild', () => {
  it('apaga o banco quando o instalador é outro e conserva na abertura seguinte', () => {
    const dir = tempDir();
    const databasePath = path.join(dir, 'agent-studio.db');
    const markerPath = path.join(dir, 'installer-build.json');
    writeFileSync(databasePath, 'antigo');
    writeFileSync(databasePath + '-wal', 'wal');

    resetDatabaseForNewBuild(databasePath, 'build-1', markerPath);

    expect(existsSync(databasePath)).toBe(false);
    expect(existsSync(databasePath + '-wal')).toBe(false);
    expect(JSON.parse(readFileSync(markerPath, 'utf8'))).toEqual({ id: 'build-1' });

    writeFileSync(databasePath, 'novo');
    resetDatabaseForNewBuild(databasePath, 'build-1', markerPath);
    expect(readFileSync(databasePath, 'utf8')).toBe('novo');

    resetDatabaseForNewBuild(databasePath, 'build-2', markerPath);
    expect(existsSync(databasePath)).toBe(false);
  });

  it('não mexe no banco sem carimbo de instalador', () => {
    const dir = tempDir();
    const databasePath = path.join(dir, 'agent-studio.db');
    writeFileSync(databasePath, 'dev');
    resetDatabaseForNewBuild(databasePath, null, path.join(dir, 'installer-build.json'));
    expect(readFileSync(databasePath, 'utf8')).toBe('dev');
    expect(readBuildStamp(path.join(dir, 'ausente.json'))).toBeNull();
  });
});
