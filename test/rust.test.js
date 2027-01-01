import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {analyze} from '../src/engine.js';

const fixture = readFileSync(new URL('./fixtures/cargo-failures.txt', import.meta.url), 'utf8');
const scan = (text, options) => analyze([{name:'build.log', text}], options);
const groups = report => report.errorGroups.map(g => [g.code ?? g.rule, g.count, g.files.map(f => f.path)]);

test('Cargo output is grouped by Clippy lint, panic and failed test', () => {
  assert.deepEqual(groups(scan(fixture)), [
    ['clippy::if_same_then_else', 1, ['src/lib.rs']],
    ['clippy::ptr_arg', 2, ['src/lib.rs']],
    ['generic-error', 2, ['build.log']],
    ['rust-panic', 2, ['src/lib.rs']],
    ['test-failure', 1, ['src/lib.rs']]
  ]);
});

test('GitHub CLI log columns do not change the Cargo groups', () => {
  const wrapped = fixture.split('\n')
    .map(line => `test\tcargo\t2026-12-26T10:00:00.0000000Z ${line}`).join('\n');
  const shape = report => report.errorGroups.map(g => [g.code ?? g.rule, g.count]);
  assert.deepEqual(shape(scan(wrapped)), shape(scan(fixture)));
});

test('panic evidence holds the test name, location and message in both formats', () => {
  const panics = scan(fixture).findings.filter(f => f.rule === 'rust-panic').map(f => f.evidence);
  assert.deepEqual(panics, [
    "thread 'tests::applies_discount' (101) panicked at src/lib.rs:24:9: assertion `left == right` failed",
    "thread 'tests::finds_first' (102) panicked at src/lib.rs:29:24: called `Option::unwrap()` on a `None` value"
  ]);
  const old = scan("thread 'main' panicked at 'index out of bounds', src\\main.rs:4:5");
  assert.deepEqual(groups(old), [['rust-panic', 1, ['src/main.rs']]]);
});

test('a panic message is redacted', () => {
  const token = 'ghp_' + 'a'.repeat(36);
  const report = scan(`thread 'main' panicked at src/main.rs:4:5:\nbad token ${token}`);
  assert.match(report.findings[0].evidence, /bad token \[REDACTED\]/);
  assert.doesNotMatch(JSON.stringify(report), new RegExp(token));
});

test('a rustc error without a code is a compiler diagnostic and does not take a later lint', () => {
  const report = scan([
    'error: expected `;`, found `}`', ' --> src/a.rs:3:10', '  |', '',
    'error: writing `&Vec` instead of `&[_]`', ' --> src/b.rs:9:20', '  |',
    '  = help: for further information visit https://rust-lang.github.io/rust-clippy/master/index.html#ptr_arg'
  ].join('\n'));
  assert.deepEqual(groups(report), [['type-error', 1, ['src/a.rs']], ['clippy::ptr_arg', 1, ['src/b.rs']]]);
});

test('warnings, passing tests and prose about panics are not findings', () => {
  assert.equal(scan([
    'warning: unused variable: `total`', ' --> src/lib.rs:2:9',
    'test tests::adds_items ... ok',
    'test tests::refuses_empty - should panic ... ok',
    'docs: explain why a thread panicked at startup'
  ].join('\n')).findings.length, 0);
});

test('an error without a source span stays generic', () => {
  assert.deepEqual(groups(scan('error: could not compile `shop` (lib) due to 3 previous errors')),
    [['generic-error', 1, ['build.log']]]);
});

test('a baseline that stored a Clippy error as generic still matches', () => {
  const text = 'error: this `if` has identical blocks\n --> src/lib.rs:2:15';
  const baseline = {schemaVersion:1, findings:[{signature:'generic-error:error: this `if` has identical blocks'}]};
  const {summary} = scan(text, {baseline});
  assert.deepEqual([summary.new, summary.resolved, summary.unchanged], [0, 0, 1]);
});

test('a failed cargo test summary is reported only when no failed test was listed', () => {
  assert.deepEqual(groups(scan('test result: FAILED. 1 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s')),
    [['test-failure', 1, ['build.log']]]);
  assert.equal(scan('test result: ok. 3 passed; 0 failed; finished in 0.01s').findings.length, 0);
});
