import { readFileSync, realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';

const nonblank = value => typeof value === 'string' && value.trim().length > 0;
const normalize = path => path.replaceAll('\\', '/').replace(/^\.\//, '');
const skipped = new Set(['pending', 'skipped', 'todo', 'disabled']);

// Only classify the leading diagnostic. Stack traces and quoted messages
// often mention other errors that did not cause this failure.
function signal(message) {
  const first = message.trimStart().split(/\r?\n/, 1)[0];
  if (/^AssertionError\b/.test(first)) return 'assertion';
  if (/^(?:Error: )?(?:Cannot find (?:module|package)|Failed to resolve import)\b/.test(first)) return 'dependency';
  if (/^(?:FATAL ERROR: .*heap out of memory|(?:Error: )?(?:ENOMEM|ENOSPC)\b)/i.test(first)) return 'resource';
  if (/^(?:Error: )?(?:Test|Hook) timed out\b/.test(first)) return 'timeout';
  return 'unknown';
}

function inspect(report, file, name) {
  if (typeof report?.success !== 'boolean' || !Array.isArray(report.testResults)) throw new Error('Invalid report');
  const result = { runnerSuccess: report.success };
  const suites = report.testResults.filter(suite => {
    if (!nonblank(suite?.name) || !Array.isArray(suite.assertionResults)) throw new Error('Invalid suite');
    const path = normalize(suite.name);
    return path === file || path.endsWith('/' + file);
  });
  if (suites.length !== 1) return { ...result, target: suites.length ? 'ambiguous' : 'missing' };
  const matches = suites[0].assertionResults.filter(test => {
    if (!nonblank(test?.fullName)) throw new Error('Invalid test');
    return test.fullName === name;
  });
  if (matches.length !== 1) return { ...result, target: matches.length ? 'ambiguous' : 'missing' };
  const { status, failureMessages } = matches[0];
  if (skipped.has(status)) return { ...result, target: 'skipped' };
  if (!Array.isArray(failureMessages) || !failureMessages.every(nonblank)) throw new Error('Invalid messages');
  if (status === 'passed' && !failureMessages.length) return { ...result, target: 'passed' };
  if (status !== 'failed' || report.success) throw new Error('Unexpected outcome');
  const signals = new Set(failureMessages.map(signal));
  return { ...result, target: 'failed', signal: signals.size > 1 ? 'mixed' : signals.values().next().value ?? 'unknown' };
}

export function diagnose(file, name, reports) {
  if (!nonblank(file) || !nonblank(name) || ![1, 2].includes(reports.length)) throw new Error('Invalid selection');
  const path = normalize(file);
  if (path.includes(':') || path.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Expected relative path');
  }
  const [before, after] = reports.map(report => inspect(report, path, name));
  if (!after) return { before };
  let transition = 'unverified';
  if (before.signal === 'assertion' && after.target === 'passed') transition = 'assertion-to-pass';
  if (before.target === 'passed' && after.target === 'failed') transition = 'pass-to-failure';
  return { before, after, transition };
}

function isEntryPoint() {
  // The installed skill may be a junction. Node can preserve it in argv only.
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url));
  } catch {
    // An importing process (e.g. node -e) may have no script path in argv.
    return false;
  }
}

if (isEntryPoint()) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true, options: { file: { type: 'string' }, name: { type: 'string' } },
    });
    if (![1, 2].includes(positionals.length)) throw new Error('Expected one or two reports');
    const reports = positionals.map(path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')));
    console.log(JSON.stringify(diagnose(values.file, values.name, reports)));
  } catch {
    // Neither raw JSON parse errors nor report paths belong in the summary.
    console.error('Check Vitest JSON and usage: node diagnose-vitest.mjs --file RELATIVE_PATH --name FULL_NAME BEFORE.json [AFTER.json]');
    process.exitCode = 1;
  }
}
