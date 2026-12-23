import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline, type Readable } from 'node:stream';
import * as zlib from 'node:zlib';
import { runWithConcurrency } from './utils.js';

export function logicalCodexPath(path: string): string {
  return path.replace(/\.zst$/, '');
}

async function walk(dir: string, paths: string[]): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(err => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, paths);
    else if (/\.jsonl(?:\.zst)?$/.test(entry.name)) paths.push(path);
  }
}

export async function collectCodexSessionFiles(base: string, dates?: Set<string>): Promise<string[]> {
  const paths: string[] = [];
  // Keep active sessions ahead of archived copies for deterministic fork attribution.
  for (const dir of ['sessions', 'archived_sessions']) {
    const files: string[] = [];
    await walk(join(base, dir), files);
    paths.push(...files.sort());
  }
  if (!dates?.size) return paths;

  // A rollout can span days. Only prune immutable compressed files when both
  // their session directory and last write predate the requested window.
  const first = [...dates].sort()[0];
  const cutoff = new Date(first + 'T00:00:00').getTime() - 86_400_000;
  const skip = new Set<string>();
  await runWithConcurrency(paths, 16, async path => {
    if (!path.endsWith('.zst')) return;
    const parts = path.match(/[\\/]sessions[\\/](\d{4})[\\/](\d{2})[\\/](\d{2})[\\/]/);
    if (parts && parts.slice(1).join('-') < first && (await stat(path)).mtimeMs < cutoff) {
      skip.add(path);
    }
  });
  return paths.filter(path => !skip.has(path));
}

// Older supported Node versions do not expose the native Zstandard decoder.
function openLog(path: string): { input: Readable; done?: Promise<boolean>; stop?: () => void } {
  if (!path.endsWith('.zst')) return { input: createReadStream(path) };
  if (typeof zlib.createZstdDecompress === 'function') {
    const file = createReadStream(path);
    const input = zlib.createZstdDecompress();
    const done = new Promise<boolean>(resolve => {
      // Some Node releases stop after the first frame without reporting an error.
      pipeline(file, input, err => resolve(!err && input.bytesWritten === file.bytesRead));
    });
    return { input, done };
  }
  const child = spawn('zstd', ['-dcq', '--', path], { stdio: ['ignore', 'pipe', 'ignore'] });
  const done = new Promise<boolean>(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 0));
  });
  return { input: child.stdout, done, stop: () => { child.kill(); } };
}

export async function* codexLines(path: string): AsyncGenerator<string> {
  const { input, done, stop } = openLog(path);
  try {
    const lines = createInterface({ input, crlfDelay: Infinity });
    let sawLine = false;
    for await (const line of lines) {
      sawLine = true;
      yield line;
    }
    if (done && (!await done || !sawLine)) throw new Error('Decoder failed');
  } catch (error) {
    if (!done) throw error;
    // Never let a partial scan replace a complete daily snapshot on the server.
    throw new Error('Cannot read Codex .jsonl.zst. Check the archive and use Node with Zstd support or install zstd.');
  } finally {
    input.destroy();
    stop?.();
  }
}
