import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const readJson = path => JSON.parse(readFileSync(path, 'utf8').trim());
const ratio = (n, d) => d ? n / d : 0;
const normalize = path => path.replaceAll('\\', '/').replace(/^(?:\.\/)+/, '');

function validAnchor(anchor) {
  const { file, lineRange } = anchor ?? {};
  return typeof file === 'string' && file.trim() &&
    Array.isArray(lineRange) && lineRange.length === 2 && lineRange.every(Number.isInteger) &&
    lineRange[0] >= 1 && lineRange[1] >= lineRange[0];
}

export function loadBench(root) {
  const names = readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^(?:R|H|G)\d+-/.test(entry.name))
    .map(entry => entry.name).sort();
  if (!names.length) throw new Error('No Tier R, R-Hard or Golden-PR cases in ' + root);
  return names.map(name => {
    const item = readJson(join(root, name, 'golden.json'));
    const { caseId, tier, isCleanControl, defects } = item;
    if (caseId !== name || !['R', 'R-Hard', 'Golden-PR'].includes(tier) || !Array.isArray(defects) ||
        isCleanControl !== (defects.length === 0)) throw new Error('Invalid case ' + name);
    const seen = new Set();
    for (const defect of defects) {
      const { id, severity, anchors = [], keywords, minKeywordHits = 2 } = defect;
      if (!id || seen.has(id) || !['P0', 'P1'].includes(severity) || !validAnchor(defect) ||
          !Array.isArray(anchors) || !anchors.every(validAnchor) ||
          !Array.isArray(keywords) || !keywords.every(k => typeof k === 'string' && k.trim()) ||
          !Number.isInteger(minKeywordHits) || minKeywordHits < 1) {
        throw new Error('Invalid defect in ' + name);
      }
      seen.add(id);
    }
    return item;
  });
}

function candidate(finding, defect, index) {
  const a = '/' + normalize(finding.file);
  let distance = Infinity;
  for (const { file, lineRange: [start, end] } of [defect, ...(defect.anchors ?? [])]) {
    const b = '/' + normalize(file);
    if (!a.endsWith(b) && !b.endsWith(a)) continue;
    distance = Math.min(distance, Math.max(start - finding.line, finding.line - end, 0));
  }
  if (distance === Infinity) return;
  const text = (finding.title + ' ' + finding.description).toLowerCase();
  const hits = [...new Set(defect.keywords.map(k => k.toLowerCase()))].filter(k => text.includes(k));
  if (distance > 3 && hits.length < (defect.minKeywordHits ?? 2)) return;
  return { index, id: defect.id, sameSeverity: finding.severity === defect.severity, distance, hits };
}

function scoreCase({ caseId, defects }, findings) {
  const candidates = [];
  const unmatched = new Set();
  let p2Count = 0;
  if (!Array.isArray(findings)) throw new Error('Expected findings array for ' + caseId);
  findings.forEach((finding, index) => {
    if (!['P0', 'P1', 'P2'].includes(finding?.severity) ||
        typeof finding.file !== 'string' || !finding.file.trim() ||
        !Number.isInteger(finding.line) || finding.line < 1 ||
        typeof finding.title !== 'string' || typeof finding.description !== 'string') {
      throw new Error('Invalid finding ' + caseId + '[' + index + ']');
    }
    if (finding.severity === 'P2') {
      p2Count++;
      return;
    }
    unmatched.add(index);
    for (const defect of defects) {
      const pair = candidate(finding, defect, index);
      if (pair) candidates.push(pair);
    }
  });

  // Stable sort preserves prediction and golden order when both priorities tie.
  candidates.sort((a, b) => b.sameSeverity - a.sameSeverity || a.distance - b.distance);
  const missed = new Set(defects.map(d => d.id));
  const matches = [];
  for (const pair of candidates) {
    if (!unmatched.has(pair.index) || !missed.has(pair.id)) continue;
    unmatched.delete(pair.index);
    missed.delete(pair.id);
    matches.push(pair);
  }
  return {
    tp: matches.length, fp: unmatched.size, fn: missed.size, p2Count,
    matches, falsePositiveIndices: [...unmatched], missed: [...missed],
  };
}

export function score(bench, prediction, label = prediction.label) {
  const { cases } = prediction;
  if (!cases || typeof cases !== 'object' || Array.isArray(cases)) throw new Error('Expected cases object');
  for (const key of Object.keys(cases)) {
    if (!bench.some(item => item.caseId === key)) throw new Error('Unknown case ' + key);
  }
  let tp = 0, fp = 0, fn = 0, p2Count = 0, cleanCases = 0, cleanCasesWithFP = 0;
  const perCase = {};
  for (const item of bench) {
    const id = item.caseId;
    const detail = scoreCase(item, Object.hasOwn(cases, id) ? cases[id] : []);
    perCase[id] = detail;
    tp += detail.tp;
    fp += detail.fp;
    fn += detail.fn;
    p2Count += detail.p2Count;
    if (item.isCleanControl) {
      cleanCases++;
      if (detail.fp) cleanCasesWithFP++;
    }
  }
  return {
    label, tp, fp, fn, precision: ratio(tp, tp + fp), recall: ratio(tp, tp + fn),
    f1: ratio(2 * tp, 2 * tp + fp + fn), cleanCases, cleanCasesWithFP,
    cleanCaseFPR: ratio(cleanCasesWithFP, cleanCases), p2Count, perCase,
  };
}

function catches(run) {
  return new Set(Object.entries(run.perCase).flatMap(([caseId, detail]) =>
    detail.matches.map(({ id }) => caseId + '/' + id)));
}

export function compare(a, b) {
  const left = catches(a), right = catches(b);
  const uniqueCatchesA = [...left].filter(id => !right.has(id));
  const uniqueCatchesB = [...right].filter(id => !left.has(id));
  const sharedCatches = [...left].filter(id => right.has(id));
  return {
    a, b, uniqueCatchesA, uniqueCatchesB, sharedCatches,
    unionRecall: ratio(left.size + uniqueCatchesB.length, a.tp + a.fn),
  };
}

const percent = n => (100 * n).toFixed(1) + '%';
const cell = value => String(value).replaceAll('|', '\\|').replace(/[\r\n]/g, ' ');

function markdown(result, bench) {
  const runs = result.a ? [result.a, result.b] : [result];
  const rows = [
    '# Tier ' + [...new Set(bench.map(item => item.tier))].join(' / '), '',
    '| Run | TP | FP | FN | Precision | Recall | F1 | Clean FP / cases | Clean FPR | P2 |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const r of runs) {
    rows.push('| ' + [cell(r.label), r.tp, r.fp, r.fn, percent(r.precision), percent(r.recall),
      percent(r.f1), r.cleanCasesWithFP + ' / ' + r.cleanCases, percent(r.cleanCaseFPR), r.p2Count].join(' | ') + ' |');
  }
  if (result.a) {
    rows.push('');
    for (const key of ['uniqueCatchesA', 'uniqueCatchesB', 'sharedCatches']) {
      const ids = result[key];
      rows.push('- ' + key + ' (' + ids.length + ') · ' + (ids.join(', ') || '—'));
    }
    rows.push('- unionRecall · ' + percent(result.unionRecall));
  }
  rows.push('', '| Run | Case | TP | FP | FN | P2 | Matched | Missed |', '|---|---|---:|---:|---:|---:|---|---|');
  for (const run of runs) {
    for (const [id, c] of Object.entries(run.perCase)) {
      rows.push('| ' + [cell(run.label), id, c.tp, c.fp, c.fn, c.p2Count,
        c.matches.map(m => m.id).join(', ') || '—', c.missed.join(', ') || '—'].join(' | ') + ' |');
    }
  }
  return rows.join('\n');
}

function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      bench: { type: 'string' }, pred: { type: 'string' }, compare: { type: 'boolean' },
      'label-a': { type: 'string' }, 'label-b': { type: 'string' }, json: { type: 'boolean' },
    },
  });
  if (!values.bench || (values.compare ? values.pred || positionals.length !== 2 : !values.pred || positionals.length)) {
    throw new Error('Expected --bench directory and either --pred file or --compare a.json b.json');
  }
  const bench = loadBench(values.bench);
  const run = (path, label) => score(bench, readJson(path), label);
  const result = values.compare
    ? compare(run(positionals[0], values['label-a']), run(positionals[1], values['label-b']))
    : run(values.pred);
  console.log(values.json ? JSON.stringify(result, null, 2) : markdown(result, bench));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
