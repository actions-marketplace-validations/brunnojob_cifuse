import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze, exportReport} from '../src/engine.js';

const scan = (text, options) => analyze([{name: 'ruby.log', text}], options);
const fixture = readFileSync(new URL('./fixtures/ruby-failures.txt', import.meta.url), 'utf8');

test('groups RuboCop offenses by rule and file, skipping corrected and info lines', () => {
  const report = scan(fixture);
  const lintGroups = report.errorGroups.filter(group => group.rule === 'lint-error');
  assert.deepEqual(lintGroups.map(({code, count, files}) => [code, count, files.map(f => [f.path, f.count])]), [
    ['Style/StringLiterals', 3, [['app/models/order.rb', 2], ['app/services/cart.rb', 1]]],
    ['Lint/UselessAssignment', 1, [['app/models/order.rb', 1]]],
    ['Lint/Syntax', 1, [['lib/tax.rb', 1]]]
  ]);
  const stringLiteral = report.findings.find(f => f.rule === 'lint-error' && f.evidence.includes('Style/StringLiterals'));
  assert.equal(stringLiteral.count, 2);
  assert.equal(
    stringLiteral.evidence,
    "app/models/order.rb:12:5 Style/StringLiterals: Prefer single-quoted strings when you don't need string interpolation or special symbols."
  );
});

test('groups RSpec failures by spec file without double-counting Failed examples', () => {
  const report = scan(fixture);
  const rspec = report.findings.filter(f => f.rule === 'test-failure');
  assert.deepEqual(rspec.map(({evidence, count}) => [evidence, count]), [
    ['spec/models/order_spec.rb:14 Order#total applies member discount: expected: 90, got: 100', 1],
    ['spec/models/order_spec.rb:22 Order#checkout raises when cart is empty: RuntimeError: cart is empty', 1],
    ['spec/services/cart_spec.rb:15 Cart#summary renders totals: expected: 10, got: 12', 1]
  ]);
  const group = report.errorGroups.find(g => g.rule === 'test-failure');
  assert.deepEqual(group.files.map(({path, kind, count}) => [path, kind, count]), [
    ['spec/models/order_spec.rb', 'source', 2],
    ['spec/services/cart_spec.rb', 'source', 1]
  ]);
});

test('parses standalone RSpec Failed examples lists and bracketed example IDs', () => {
  const report = scan([
    'Failed examples:',
    '',
    'rspec ./spec/models/order_spec.rb:14 # Order#total applies member discount',
    "rspec './spec/models/order_spec.rb[1:2:1]' # Order#total applies coupon",
    'rspec ./spec/services/cart_spec.rb:19 # Cart#summary renders totals'
  ].join('\n'));
  assert.equal(report.summary.signals, 3);
  assert.equal(report.summary.groups, 3);
  const group = report.errorGroups.find(g => g.rule === 'test-failure');
  assert.deepEqual(group.files.map(({path, count}) => [path, count]), [
    ['spec/models/order_spec.rb', 2],
    ['spec/services/cart_spec.rb', 1]
  ]);
  assert.equal(report.findings[1].evidence, 'spec/models/order_spec.rb[1:2:1] Order#total applies coupon');
});

test('reads RSpec load errors and preserves more specific diagnoses', () => {
  const report = scan([
    'An error occurred while loading ./spec/models/order_spec.rb.',
    "Failure/Error: require 'missing_dep'",
    '',
    'LoadError:',
    '  cannot load such file -- missing_dep',
    "# ./spec/models/order_spec.rb:1:in `require'",
    '',
    'Failures:',
    '',
    '  1) Checkout calls payment gateway',
    '     Failure/Error: gateway.charge!',
    '     Errno::ECONNREFUSED:',
    '       Connection refused - connect(2) for "127.0.0.1" port 9200',
    "     # ./spec/requests/checkout_spec.rb:11:in `block (2 levels) in <top (required)>'",
    '',
    'ERROR: unrelated build step failed'
  ].join('\n'));
  assert.deepEqual(report.findings.map(f => [f.rule, f.evidence]), [
    ['test-failure', 'spec/models/order_spec.rb:1 Load failure: LoadError: cannot load such file -- missing_dep'],
    ['test-failure', 'spec/requests/checkout_spec.rb:11 Checkout calls payment gateway: Errno::ECONNREFUSED: Connection refused - connect(2) for "127.0.0.1" port 9200'],
    ['network-failure', 'Errno::ECONNREFUSED:'],
    ['generic-error', 'ERROR: unrelated build step failed']
  ]);
});

test('reads Windows paths, Ruby filenames, R/F severities, ##[error] and GitHub log columns', () => {
  const report = scan([
    'C:\\repo\\My Shop\\app\\order.rb:4:1: R: Metrics/AbcSize: Assignment Branch Condition size is too high. [22/17]',
    'Gemfile:8:1: C: Bundler/OrderedGems: Gems should be sorted in an alphabetical order.',
    'tasks/release.rake:12:3: F: Lint/Syntax: unexpected token $end',
    'lint\trubocop\t2026-12-29T00:00:00.0000000Z ##[error]./shop.gemspec:5:3: W: Gemspec/RequiredRubyVersion: Set required_ruby_version.'
  ].join('\n'));
  assert.deepEqual(report.errorGroups.map(({code, files}) => [code, files.map(f => f.path)]), [
    ['Metrics/AbcSize', ['C:/repo/My Shop/app/order.rb']],
    ['Bundler/OrderedGems', ['Gemfile']],
    ['Lint/Syntax', ['tasks/release.rake']],
    ['Gemspec/RequiredRubyVersion', ['shop.gemspec']]
  ]);
});

test('skips passing runs, bare rerun commands, prose and non-Ruby diagnostics', () => {
  const report = scan([
    'Inspecting 12 files',
    '............',
    '12 files inspected, no offenses detected',
    'Finished in 0.45 seconds (files took 0.12 seconds to load)',
    '24 examples, 0 failures',
    'rspec ./spec/models/order_spec.rb:14',
    'The guide mentions app/models/order.rb:12:5: C: Style/StringLiterals: use single quotes.',
    'app/models/order.rb:12:5: I: Style/OptionalNotice: informational message',
    'app/models/order.rb:12:5: C: [Corrected] Style/StringLiterals: already fixed',
    'Failures:',
    '  1) Not an RSpec failure because there is no marker or backtrace'
  ].join('\n'));
  assert.equal(report.summary.groups, 0);
  assert.equal(scan('src/a.ts(1,2): error TS2322: broken').findings[0].rule, 'type-error');
});

test('does not carry RSpec state across combined CI log streams', () => {
  const report = scan([
    ['a', 'Failures:'],
    ['a', '  1) Order#total applies discount'],
    ['a', '     Failure/Error: expect(1).to eq(2)'],
    ['b', "     # ./spec/other_spec.rb:9:in `block'"],
    ['b', '  2) Stranded numbered item'],
    ['b', '     Failure/Error: expect(3).to eq(4)'],
    ['c', 'Failures:'],
    ['c', '  1) Order#total applies discount'],
    ['c', '     Failure/Error: expect(1).to eq(2)'],
    ['c', "     # ./spec/order_spec.rb:14:in `block'"],
    ['d', 'rspec ./spec/order_spec.rb:14 # Order#total applies discount']
  ].map(([job, text]) => `${job}\tstep\t2026-12-29T00:00:00.0000000Z ${text}`).join('\n'));
  assert.doesNotMatch(report.findings[0].evidence, /other_spec/);
  assert.ok(!report.findings.some(f => f.evidence.includes('Stranded numbered item')));
  // Stream d's summary line is not suppressed by stream c's Failures block, so it increments count to 2.
  assert.equal(report.summary.signals, 3);
  const specFinding = report.findings.find(f => f.evidence.startsWith('spec/order_spec.rb:14'));
  assert.equal(specFinding.count, 2);
});

test('baselines survive moved RuboCop offenses and RSpec lines', () => {
  const rubocop = line => `app/models/order.rb:${line}:5: C: Style/StringLiterals: Prefer single-quoted strings.`;
  const rspec = line => `Failed examples:\n\nrspec ./spec/models/order_spec.rb:${line} # Order#total applies discount`;

  const baseLint = {schemaVersion: 1, findings: [{signature: scan(rubocop(12)).findings[0].signature}]};
  const movedLint = scan(rubocop(48), {baseline: baseLint});
  assert.deepEqual([movedLint.summary.new, movedLint.summary.resolved], [0, 0]);

  const baseSpec = {schemaVersion: 1, findings: [{signature: scan(rspec(14)).findings[0].signature}]};
  const movedSpec = scan(rspec(44), {baseline: baseSpec});
  assert.deepEqual([movedSpec.summary.new, movedSpec.summary.resolved], [0, 0]);

  // Older baselines may have stored the "Failed examples:" header as a test-failure.
  const legacy = {schemaVersion: 1, findings: [{signature: 'test-failure:failed examples:'}]};
  const upgraded = scan(rspec(14), {baseline: legacy});
  assert.deepEqual([upgraded.summary.new, upgraded.summary.resolved], [0, 0]);
});

test('supports Portuguese wording, redacts secrets and keeps safe exports private', async () => {
  const report = scan([
    'app/models/order.rb:12:5: C: Style/StringLiterals: TOKEN=sample-secret in string literal.',
    'Failed examples:',
    'rspec ./spec/models/order_spec.rb:14 # Order uses TOKEN=other-secret'
  ].join('\n'), {lang: 'pt-BR'});
  assert.deepEqual(report.findings.map(f => f.title), ['Regra de lint violada', 'Asserção de teste falhou']);
  assert.doesNotMatch(JSON.stringify(report), /sample-secret|other-secret/);
  const exported = JSON.stringify(await exportReport(report));
  assert.doesNotMatch(exported, /in string literal|Order uses/);
});

test('numbered RSpec examples keep distinct identities and match across full and summary baselines', () => {
  const full = [
    'Failures:',
    '',
    '  1) Order#total handles case 1',
    '     Failure/Error: expect(1).to eq(2)',
    "     # ./spec/models/order_spec.rb:10:in `block'",
    '',
    '  2) Order#total handles case 2',
    '     Failure/Error: expect(3).to eq(4)',
    "     # ./spec/models/order_spec.rb:18:in `block'",
    '',
    'Failures:',
    '',
    '  1) Order#total handles case 1',
    '     Failure/Error: expect(1).to eq(2)',
    "     # ./spec/models/order_spec.rb:10:in `block'"
  ].join('\n');
  const report = scan(full);
  assert.deepEqual(report.findings.map(f => f.count), [2, 1]);

  const summary = [
    'Failed examples:',
    'rspec ./spec/models/order_spec.rb:99 # Order#total handles case 1',
    'rspec ./spec/models/order_spec.rb:105 # Order#total handles case 2'
  ].join('\n');
  const compared = scan(summary, {baseline: {schemaVersion: 1, findings: report.findings.map(({signature}) => ({signature}))}});
  assert.deepEqual([compared.summary.new, compared.summary.resolved], [0, 0]);
});

test('unrelated FAIL or ERROR lines after a truncated RSpec failure are not swallowed', () => {
  const report = scan([
    'Failures:',
    '  1) Order#total applies discount',
    '     Failure/Error: expect(1).to eq(2)',
    '',
    'FAIL deployment stage',
    'ERROR: post-test check failed'
  ].join('\n'));
  assert.deepEqual(report.findings.map(f => [f.rule, f.evidence]), [
    ['test-failure', 'Order#total applies discount: expect(1).to eq(2)'],
    ['test-failure', 'FAIL deployment stage'],
    ['generic-error', 'ERROR: post-test check failed']
  ]);
});

test('long lines and large RSpec runs stay fast', () => {
  const started = performance.now();
  scan([
    'app/a.rb:'.repeat(1800),
    'rspec ' + './spec/a_spec.rb:1 '.repeat(800),
    'app/a.rb:1:2: C: ' + 'Style/'.repeat(2500),
    'Failures:\n1) x\n# ' + './spec/a.rb:1:in '.repeat(900)
  ].join('\n'));
  assert.ok(performance.now() - started < 2000);

  const count = 1000;
  const blocks = ['Failures:'];
  const summary = ['Failed examples:'];
  for (let i = 1; i <= count; i++) {
    blocks.push(`  ${i}) Suite#case ${i}`, '     Failure/Error: expect(a).to eq(b)', `     # ./spec/suite_spec.rb:${i}:in \`block'`, '');
    summary.push(`rspec ./spec/suite_spec.rb:${i} # Suite#case ${i}`);
  }
  const bulkStart = performance.now();
  const bulk = scan([...blocks, ...summary].join('\n'));
  const elapsed = performance.now() - bulkStart;
  assert.equal(bulk.summary.signals, count);
  assert.equal(bulk.summary.groups, count);
  assert.ok(elapsed < 5000, `Expected < 5000ms for ${count} RSpec failures, took ${elapsed.toFixed(1)}ms`);
});
