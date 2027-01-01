import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {analyze, csv, exportReport} from '../src/engine.js';
import {enrich} from '../src/context.js';

const header = ['signature', 'tool', 'severity', 'count', 'location', 'sample'];
const log = [
  'src/a.ts(9,1): error TS2322: Type PrivateType',
  'unrelated output',
  'src/a.ts(9,1): error TS2322: Type PrivateType',
  'unrelated output',
  'src/b.ts(4,1): error TS2322: Type ThirdPrivateType',
  'fatal: TOKEN=neverDisplayThis'
].join('\n');
const run = (input, ...args) => spawnSync(process.execPath, ['bin/cifuse.js', '-', '--format', 'csv', ...args], {input, encoding: 'utf8'});

// A strict RFC 4180 reader: CRLF ends each record and a quote is only legal inside a quoted cell.
function parse(text) {
  const rows = [];
  let row = [], cell = '', quoted = false, i = 0;
  assert.ok(text.endsWith('\r\n'), 'the last record ends with CRLF');
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 2; }
      else if (c === '"') { quoted = false; i++; assert.match(text.slice(i, i + 2), /^(?:,|\r\n)/, 'a closing quote ends the cell'); }
      else { cell += c; i++; }
    } else if (c === '"') { assert.equal(cell, '', 'a quote opens a cell'); quoted = true; i++; }
    else if (c === ',') { row.push(cell); cell = ''; i++; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i += 2; }
    else { assert.doesNotMatch(c, /[\r\n]/, 'a bare line break needs quotes'); cell += c; i++; }
  }
  assert.equal(quoted, false);
  for (const cells of rows) assert.equal(cells.length, header.length);
  return rows;
}
// A report with one error group and one signature, as the engine would share it.
const reportOf = ({path = 'build.log', kind = 'log', title = 'Title', code = null, signature = 'sha256:abc', line = 3}) => ({
  lang: 'en',
  findings: [{signature, rule: 'generic-error', title, hint: 'Hint', count: 2, locations: []}],
  errorGroups: [{code, rule: 'generic-error', title, count: 2, files: [{path, kind, count: 2,
    findings: [{signature, count: 2, firstLocation: {file: 'build.log', line}, locationIndexes: []}]}]}]
});

test('CSV has one row per error group, file and signature', () => {
  const result = run(log);
  assert.equal(result.status, 0, result.stderr);
  const [columns, ...rows] = parse(result.stdout);
  assert.deepEqual(columns, header);
  assert.deepEqual(rows.map(row => row.slice(1)), [
    ['type-error', 'error', '2', 'src/a.ts', 'TS2322 · Static type or compiler diagnostic'],
    ['type-error', 'error', '1', 'src/b.ts', 'TS2322 · Static type or compiler diagnostic'],
    ['generic-error', 'error', '1', 'stdin:6', 'Unclassified failure signal']
  ]);
  for (const [signature] of rows) assert.match(signature, /^sha256:[a-f0-9]{64}$/);
  assert.equal(new Set(rows.map(row => row[0])).size, 3);
  assert.doesNotMatch(result.stdout, /PrivateType|neverDisplayThis/);
});

test('CSV quotes commas, quotes and line breaks', async () => {
  const cases = [
    ['logs/a,b.log', '"logs/a,b.log:3"'],
    ['logs/"quoted".log', '"logs/""quoted"".log:3"'],
    ['logs/two\nlines.log', '"logs/two\nlines.log:3"'],
    ['logs/two\r\nlines.log', '"logs/two\r\nlines.log:3"'],
    ['logs/a, "b"\nc.log', '"logs/a, ""b""\nc.log:3"'],
    ['logs/a;b.log', '"logs/a;b.log:3"'],
    ['logs/plain name.log', 'logs/plain name.log:3']
  ];
  for (const [path, cell] of cases) {
    const text = csv(reportOf({path})) + '\r\n';
    assert.equal(text, `${header.join(',')}\r\nsha256:abc,generic-error,error,2,${cell},Title\r\n`);
    assert.deepEqual(parse(text)[1], ['sha256:abc', 'generic-error', 'error', '2', path + ':3', 'Title']);
  }
  const sample = parse(csv(reportOf({title: 'Disk, "full"\nor read-only', code: 'E,1'})) + '\r\n')[1][5];
  assert.equal(sample, 'E,1 · Disk, "full"\nor read-only');

  // The same holds for a log name that reaches the report through the engine.
  const name = 'job "build", step 2\nrun.log';
  const report = await exportReport(enrich(analyze([{name, text: 'fatal: stopped'}])));
  assert.deepEqual(parse(csv(report) + '\r\n')[1].slice(1), ['generic-error', 'error', '1', name + ':1', 'Unclassified failure signal']);
});

test('CSV keeps a spreadsheet from running a cell as a formula', () => {
  for (const path of ['=HYPERLINK("http://example.invalid")', '+1', '-1', '@SUM(A1)', '\tcmd', '\rcmd', '\nlabel', '  =1+1']) {
    const [, row] = parse(csv(reportOf({path})) + '\r\n');
    assert.equal(row[4], "'" + path + ':3');
  }
  // A control character before a marker becomes a space, and the cell is still kept literal.
  for (const [path, cell] of [['\x07=1+1', " =1+1"], [' \t@SUM(A1)', ' \t@SUM(A1)'], ['\u00a0-1', '\u00a0-1']])
    assert.equal(parse(csv(reportOf({path})) + '\r\n')[1][4], "'" + cell + ':3');
  // Leading whitespace alone, or a marker later in the cell, needs no apostrophe.
  for (const path of ['  build.log', 'a =1+1', 'logs/-x.log', 'x\n=1'])
    assert.equal(parse(csv(reportOf({path})) + '\r\n')[1][4], path + ':3');
  // Embedded control characters and half a surrogate pair are replaced.
  assert.equal(parse(csv(reportOf({path: 'a=b\x07\x7f\x9f\u2028\u202e\u2066\u2069.log'})) + '\r\n')[1][4], 'a=b       .log:3');
  assert.equal(parse(csv(reportOf({path: 'a\ud800b.log'})) + '\r\n')[1][4], 'a\ufffdb.log:3');
  // A name that looks like a secret assignment keeps its line.
  assert.equal(parse(csv(reportOf({path: 'k8s/secret'})) + '\r\n')[1][4], 'k8s/secret:3');
  assert.doesNotMatch(csv(reportOf({title: 'TOKEN=neverDisplayThis'})), /neverDisplayThis/);
});

test('CSV names a source file without a line and a log file with one', async () => {
  // One signature covers both lines of src/a.ts, so no single line would be right.
  const text = ['src/a.ts(9,1): error TS2322: Type A', 'ok', 'src/a.ts(50,1): error TS2322: Type A', 'FAIL tests/auth.test.ts', 'fatal: stopped'].join('\n');
  const report = await exportReport(enrich(analyze([{name: 'build.log', text}, {name: 'deploy.log', text: 'ok\nfatal: stopped'}])));
  assert.deepEqual(parse(csv(report) + '\r\n').slice(1).map(row => row.slice(3, 5)),
    [['2', 'src/a.ts'], ['1', 'tests/auth.test.ts'], ['1', 'build.log:5'], ['1', 'deploy.log:2']]);
  // A report that was not enriched or shared gives the same locations.
  assert.deepEqual(parse(csv(analyze([{name: 'build.log', text}])) + '\r\n').slice(1).map(row => row[4]),
    ['src/a.ts', 'tests/auth.test.ts', 'build.log:5']);
});

test('CSV follows --redact', () => {
  const text = 'fatal: mail dev@example.invalid\nfatal: stopped';
  const plain = run(text), redacted = run(text, '--redact');
  assert.equal(redacted.status, 0, redacted.stderr);
  assert.equal(parse(redacted.stdout).length, 3);
  assert.doesNotMatch(plain.stdout + redacted.stdout, /example\.invalid/);
});

test('CSV respects --top, the language, the threshold and --output', async () => {
  const result = run(log, '--top', '1', '--lang', 'pt-BR', '--fail-on', 'findings');
  assert.equal(result.status, 1, result.stderr);
  const rows = parse(result.stdout);
  assert.deepEqual(rows[0], header);
  assert.deepEqual(rows.slice(1).map(row => row.slice(1)), [
    ['type-error', 'error', '2', 'src/a.ts', 'TS2322 · Erro de tipos ou compilação'],
    ['type-error', 'error', '1', 'src/b.ts', 'TS2322 · Erro de tipos ou compilação']
  ]);
  assert.throws(() => csv(reportOf({}), {top: 0}), RangeError);

  const directory = await mkdtemp(join(tmpdir(), 'cifuse-csv-'));
  try {
    const path = join(directory, 'report.csv');
    const saved = run(log, '--output', path);
    assert.equal(saved.status, 0, saved.stderr);
    assert.equal(saved.stdout, '');
    assert.equal(await readFile(path, 'utf8'), run(log).stdout);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
});

test('CSV of a log without failures is the header row, also with --quiet', () => {
  for (const args of [[], ['--quiet']]) {
    const result = run('all good', ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, header.join(',') + '\r\n');
  }
});

test('other format names are still refused', () => {
  for (const format of ['tsv', 'CSV', 'csv,json']) {
    const result = spawnSync(process.execPath, ['bin/cifuse.js', '-', '--format', format], {input: log, encoding: 'utf8'});
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'CIFuse: Format must be json, markdown, github, junit, sarif or csv\n');
  }
  const details = run(log, '--local-details');
  assert.equal(details.status, 2);
  assert.equal(details.stdout, '');
});
