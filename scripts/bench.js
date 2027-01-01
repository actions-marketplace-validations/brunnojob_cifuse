// Synthetic 10MB+ CI log benchmark (Node stdlib only, zero external deps).
import { performance } from 'node:perf_hooks';
import { analyze } from '../src/engine.js';

const TARGET_BYTES = Number(process.argv[2] ?? 10 * 1024 * 1024);
if (!Number.isSafeInteger(TARGET_BYTES) || TARGET_BYTES < 1 || TARGET_BYTES > 64 * 1024 * 1024) {
  console.error('Expected a byte count between 1 and 67108864.');
  process.exit(1);
}
const CHUNK_LIMIT = 4 * 1024 * 1024; // stays under engine.js 5 MiB per-call limit
const NOISE_LINE = '[2027-01-01T12:00:00Z] info runner: compiling module src/app/worker.js (ok)\n';
const FAILURE_CHUNK = [
  'ERROR in ./src/index.js:12:5',
  "Module not found: Error: Can't resolve './missing-helper' in '/repo/src'",
  'FAIL test/sample.test.js',
  '  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:',
  '  + actual - expected',
  '  + 1',
  '  - 2',
  '',
].join('\n');

// All generated blocks are ASCII. Keep each failure together across slices.
const sliceTexts = [];
let bytes = 0;
let lines = 0;
let part = '';
for (let i = 0; bytes < TARGET_BYTES; i++) {
  const block = i % 500 === 0 ? FAILURE_CHUNK : NOISE_LINE;
  if (part.length + block.length > CHUNK_LIMIT) {
    sliceTexts.push(part);
    part = '';
  }
  part += block;
  bytes += block.length;
  lines += block.split('\n').length - 1;
}
sliceTexts.push(part);
const inputMB = Number((bytes / (1024 * 1024)).toFixed(2));

const start = performance.now();
let totalFindings = 0;
for (let idx = 0; idx < sliceTexts.length; idx++) {
  const report = analyze([{ name: `synthetic-part-${idx + 1}.log`, text: sliceTexts[idx] }]);
  totalFindings += report.findings.length;
}
const elapsedMs = Number((performance.now() - start).toFixed(2));
const peakRssMB = Number((process.resourceUsage().maxRSS / 1024).toFixed(2));

console.log(
  JSON.stringify(
    {
      inputMB,
      chunks: sliceTexts.length,
      lines,
      findings: totalFindings,
      elapsedMs,
      peakRssMB,
    },
    null,
    2
  )
);
