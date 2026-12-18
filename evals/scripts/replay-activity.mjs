import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { shellSegments } from './extract-transcript-metrics.mjs';

function invokesTsc(line) {
  for (const { words } of shellSegments(line.replace(/^\$\s+/, ''))) {
    const [exe, arg, script] = words;
    // Unwrap the PowerShell command displayed by T3, never arbitrary quoted arguments.
    const wrapped = /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(exe)
      && /^-Command$/i.test(arg) && words.length === 3;
    for (const { words: [tool, path] } of wrapped ? shellSegments(script) : [{ words }]) {
      if (/^tsc$/i.test(tool) || (/^node$/i.test(tool) && /^(?:\.\/)?node_modules\/typescript\/bin\/tsc$/i.test(path))) return true;
    }
  }
  return false;
}

// T3 activity lacks reliable cwd and input snapshots. Keep these observations
// separate from workflow grades and exact-repeat comparisons.
export function replayActivity({ thread, recentRuns, items }) {
  const run = recentRuns?.[0];
  const start = Date.parse(run?.startedAt), end = Date.parse(run?.completedAt);
  if (thread?.runCount !== 1 || recentRuns?.length !== 1 || !run?.runId ||
      run.status !== 'completed' || !Number.isFinite(end - start) || end < start ||
      !Array.isArray(items) || !items.length || items.length !== thread.itemCount) {
    throw new Error('Expected complete activity for one completed run');
  }
  const result = {
    wallSec: (end - start) / 1000, firstChangeSec: null, commandsBeforeChange: null,
    commands: 0, truncatedCommands: 0, tscCommands: 0, missingTsc: 0, heapErrors: 0,
  };
  for (const [index, item] of [...items].sort((a, b) => a.position - b.position).entries()) {
    if (item.position !== index || item.runId !== run.runId) {
      throw new Error('Missing, duplicate or mixed activity positions');
    }
    if (item.type === 'file_change' && item.status === 'completed' && result.firstChangeSec === null) {
      const changed = Date.parse(item.updatedAt);
      if (!Number.isFinite(changed) || changed < start || changed > end) {
        throw new Error('Invalid first change timestamp');
      }
      result.firstChangeSec = (changed - start) / 1000;
      result.commandsBeforeChange = result.commands;
    }
    if (item.type !== 'command_execution') continue;
    result.commands++;
    if (item.textTruncated) result.truncatedCommands++;
    const text = item.text ?? '';
    const lineEnd = text.indexOf('\n');
    const command = lineEnd < 0 ? text : text.slice(0, lineEnd);
    const output = lineEnd < 0 ? '' : text.slice(lineEnd + 1);
    if (invokesTsc(command)) result.tscCommands++;
    if (/^Error: Cannot find module ['"][^\r\n]*[\\/]typescript[\\/]bin[\\/]tsc['"]/m.test(output)) result.missingTsc++;
    if (/^FATAL ERROR: .*heap out of memory/im.test(output)) result.heapErrors++;
  }
  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length !== 3) throw new Error();
    console.log(JSON.stringify(replayActivity(JSON.parse(readFileSync(process.argv[2], 'utf8')))));
  } catch {
    // Parse errors can contain fragments of private activity.
    console.error('Expected one complete single-run activity JSON file. Check pages, positions and timestamps.');
    process.exitCode = 1;
  }
}
