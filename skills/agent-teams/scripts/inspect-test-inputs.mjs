import { createHash } from 'node:crypto';
import { createReadStream, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

// Callers supply trusted, stable roots. Inspect each component separately so
// a dependency junction never silently becomes a fixture source.
function inspect(root, path) {
  let at = '';
  for (const part of path.split('/')) {
    at = at ? at + '/' + part : part;
    let stat;
    try {
      stat = lstatSync(join(root, at));
    } catch (error) {
      return { kind: error.code === 'ENOENT' ? 'missing' : 'unavailable', at };
    }
    if (stat.isSymbolicLink()) return { kind: 'link', at };
    if (at === path) {
      return { kind: stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : 'other' };
    }
    if (!stat.isDirectory()) return { kind: 'not-directory', at };
  }
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest();
}

async function main() {
  const { positionals, values } = parseArgs({
    options: { compare: { type: 'string' } }, allowPositionals: true,
  });
  const paths = [...new Set(positionals.map(path =>
    path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '')))];
  if (!paths.length || paths.some(path => /[:\x00-\x1f]/.test(path) ||
    path.split('/').some(part => !part || part === '.' || part === '..'))) {
    throw new Error('Invalid relative input');
  }
  const root = process.cwd();
  const reference = values.compare === undefined ? undefined : resolve(values.compare);
  if (reference && (!values.compare || !lstatSync(reference).isDirectory())) {
    throw new Error('Invalid comparison directory');
  }
  const rows = [];
  for (const path of paths) {
    const row = { path, current: inspect(root, path) };
    if (reference) {
      row.reference = inspect(reference, path);
      row.sameBytes = null;
      if (row.current.kind === 'file' && row.reference.kind === 'file') {
        const a = await digest(join(root, path));
        const b = await digest(join(reference, path));
        row.sameBytes = a.equals(b);
      }
    }
    rows.push(row);
  }
  console.log(JSON.stringify(rows));
}

try {
  await main();
} catch {
  console.error('Check readable inputs and usage: node inspect-test-inputs.mjs [--compare DIR] RELATIVE_PATH ...');
  process.exitCode = 1;
}
