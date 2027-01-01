import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {swiftReader} from '../src/swift.js';
import {analyze, markdown} from '../src/engine.js';

const fixture = readFileSync(
  new URL('./fixtures/swift-build.log', import.meta.url),
  'utf8'
);

test('parses Swift compiler errors from the fixture', () => {
  const read = swiftReader();
  const findings = fixture
    .split(/\r?\n/)
    .map(line => read(line))
    .filter(Boolean);

  const errors = findings.filter(finding => finding.path);

  assert.equal(errors.length, 2);

  assert.deepEqual(errors[0], {
    path: '/home/runner/work/app/Sources/App/main.swift',
    line: 12,
    column: 5,
    detail: "cannot find 'userName' in scope",
    evidence: "/home/runner/work/app/Sources/App/main.swift:12:5 cannot find 'userName' in scope"
  });
});

test('recognizes the Swift build failed marker', () => {
  const read = swiftReader();
  const result = read('** BUILD FAILED **');

  assert.equal(result.detail, 'Swift build failed');
});

test('ignores Swift warnings and unrelated output', () => {
  const read = swiftReader();

  assert.equal(
    read('Sources/App/main.swift:12:5: warning: unused variable'),
    undefined
  );

  assert.equal(read('Building for debugging...'), undefined);
});
test('includes Swift source path, line and column in the report', () => {
  const report = analyze([{
    name: 'swift-build.log',
    text: fixture
  }]);

  const finding = report.findings.find(item =>
    item.rule === 'swift-compilation' &&
    item.codeLocations?.some(location => location.path.endsWith('main.swift'))
  );

  assert.ok(finding, 'Expected a Swift finding with a source location');

  const location = finding.codeLocations.find(item =>
    item.path.endsWith('main.swift')
  );

  assert.equal(location.line, 12);
  assert.equal(location.column, 5);

  const output = markdown(report);

  assert.match(output, /main\.swift:12:5/);
});
test('parses Windows paths and GitHub Actions error annotations', () => {
  const read = swiftReader();

  const result = read(
    '##[error]C:\\Users\\runner\\App\\Sources\\Main.swift:15:8: error: cannot find symbol'
  );

  assert.deepEqual(result, {
    path: 'C:/Users/runner/App/Sources/Main.swift',
    line: 15,
    column: 8,
    detail: 'cannot find symbol',
    evidence: 'C:/Users/runner/App/Sources/Main.swift:15:8 cannot find symbol'
  });
});