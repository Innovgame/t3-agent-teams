import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { digest, gateEnvironment, receiptId, run, snapshot } from './gate-receipt.mjs';

function capture(args) {
  const separator = args.indexOf('--');
  if (separator < 0) throw new Error();
  const { values } = parseArgs({
    args: args.slice(0, separator),
    options: { cli: { type: 'string' }, name: { type: 'string' }, 'timeout-ms': { type: 'string' } },
  });
  const argv = args.slice(separator + 1);
  const timeout = Number(values['timeout-ms']);
  if (!argv[0] || !values.name?.trim() || /[\x00-\x1f]/.test(values.name)
      || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647
      || !/^\r?\n$/.test(run('git', ['rev-parse', '--show-prefix']))) throw new Error();

  const before = snapshot(values.cli);
  const start = performance.now();
  // The caller supplies argv directly. No receipt or project file can specify a command.
  // Keep both of the child's streams separate from machine-readable stdout.
  const result = spawnSync(argv[0], argv.slice(1), {
    env: gateEnvironment(), stdio: ['ignore', 2, 2], timeout, killSignal: 'SIGKILL',
    windowsHide: true, shell: false,
  });
  const durationMs = Math.round(performance.now() - start);
  let outcome = 'exited';
  if (result.error?.code === 'ETIMEDOUT') outcome = 'timeout';
  else if (result.error) outcome = 'launch-error';
  else if (result.signal || result.status === null) outcome = 'interrupted';
  let after = null;
  try {
    const current = snapshot(values.cli);
    if (current.instance === before.instance) after = current.id;
  } catch {
    // Preserve the actual attempt even if post-run verification fails.
  }
  const receipt = {
    version: 1, attempt: randomBytes(32).toString('hex'), name: values.name,
    commandHash: digest(argv), instance: before.instance, before: before.id, after,
    durationMs, outcome, exitCode: outcome === 'exited' ? result.status : null,
  };
  return { ...receipt, id: receiptId(receipt) };
}

try {
  const receipt = capture(process.argv.slice(2));
  console.log(JSON.stringify(receipt));
  if (receipt.exitCode !== 0 || receipt.before !== receipt.after) {
    process.exitCode = receipt.exitCode > 0 && receipt.exitCode < 256 ? receipt.exitCode : 1;
  }
} catch {
  console.error('Check Git root and usage: node capture-gate.mjs --cli ABSOLUTE_PATH --name NAME --timeout-ms N -- EXE [ARGS...]');
  process.exitCode = 1;
}
