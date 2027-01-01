// Reads Vitest and Jest failure blocks, so one failing test is one finding
// instead of one per FAIL / assertion / Expected / stack line.
// Jest also runs every script below __tests__, whatever its name.
const testFile = String.raw`(?:[\w@./\\-]+\.(?:test|spec)|(?=(?:[\w@./\\-]*[\\/])?__tests__[\\/])[\w@./\\-]+)\.[cm]?[tj]sx?`;
// With several projects, their name comes before the file: "|web| a.test.ts" in Vitest, "web a.test.ts"
// in Jest and in older colored Vitest output. A path is never a project.
const project = String.raw`(?:(?:\|[^|]{1,100}\||[^\s|/\\][^|/\\]{0,100}?)\s+)??`;
const isTestFile = new RegExp(`^(?:[A-Za-z]:)?${testFile}$`);
const vitestFail = new RegExp(String.raw`^FAIL\s+${project}(${testFile})\s+>\s+(.+)$`);
const suiteFail = new RegExp(String.raw`^FAIL\s+${project}(${testFile})(?:\s+\[\s*\1\s*\])?(?:\s+\(\d+ tests?\))?$`);
const jestTest = /^●\s+(.+)$/;
const location = /^(?:❯\s+(?:.*?\s+)?|at\s+(?:.*?\s+\()?)((?:[A-Za-z]:)?[\w@./\\-]+\.[cm]?[tj]sx?):(\d+):\d+\)?$/;
const summary = /^(?:Test Suites:|Tests:|Snapshots:|Time:|Ran all test suites|Test Files\s|Duration\s)/;
const blockEnd = line => /^(?:PASS|FAIL)\s/.test(line) || summary.test(line);
const normalize = value => value.replaceAll('\\', '/').replace(/^\.\//, '');
const collapsible = /^(?:AssertionError\b|Expected:|Received:|expect\(|[-+]\s|❯\s|at\s+.*:\d+:\d+\)?$)/;

export function jsTestReader(all, {clean, stream, rules}) {
  const results = new Map();
  const rule = rules.find(entry => entry.id === 'js-test-failure');
  const lineAt = i => i >= 0 && i < all.length ? clean(all[i]).replace(/^##\[error\]\s*/, '') : '';

  // Assertion text and the first project location below a failure heading.
  function detail(from, prefix) {
    let message, messageIndex, expected, received, place, fallback;
    for (let j = from + 1; j < Math.min(from + 61, all.length) && stream(all[j]) === prefix; j++) {
      const line = lineAt(j);
      if (blockEnd(line) || jestTest.test(line)) break;
      const site = location.exec(line);
      if (site && !site[1].includes('node_modules')) {
        const found = {path: normalize(site[1]), line: site[2]};
        fallback ??= found;
        if (isTestFile.test(found.path)) place ??= found;
      }
      if (!message && /^(?:AssertionError\b|Error:|TypeError:|ReferenceError:|expect\()/.test(line)) {
        message = line;
        messageIndex = j;
      } else if (!expected && /^Expected:/.test(line)) expected = line;
      else if (!received && /^Received:/.test(line)) received = line;
      else if (!message && line && !/^(?:[-+]\s|❯|at\s|\d+\||\||\^)/.test(line) && j <= from + 3) message = line;
    }
    const parts = [message, expected, received].filter(Boolean);
    return {text: parts.join(' '), messageIndex, place: place ?? fallback};
  }

  function record(index, file, name, prefix, headingIndex = index) {
    const {text, messageIndex, place} = detail(headingIndex, prefix);
    const path = place?.path ?? normalize(file);
    const label = name === file ? normalize(file) : `${normalize(file)} > ${name}`;
    const evidence = `${place ? `${place.path}:${place.line} ` : ''}${label}${text ? ': ' + text : ''}`;
    const finding = {rule, code: null, path, evidence,
      signature: rule.id + ':' + JSON.stringify([normalize(file), name])};
    results.set(index, finding);
    // Collapse only the lines that restate this failure; a more specific
    // diagnosis below (missing module, network, ...) stays visible.
    for (let j = headingIndex + 1; j < Math.min(headingIndex + 61, all.length) && stream(all[j]) === prefix; j++) {
      const line = lineAt(j);
      if (blockEnd(line) || jestTest.test(line)) break;
      if ((j === messageIndex || collapsible.test(line)) && !results.has(j)) results.set(j, {duplicateOf: finding});
    }
    return finding;
  }

  let currentFile, currentStream, suiteIndex;
  for (let i = 0; i < all.length; i++) {
    const prefix = stream(all[i]);
    if (prefix !== currentStream) { currentStream = prefix; currentFile = undefined; suiteIndex = undefined; }
    const line = lineAt(i);
    const vitest = vitestFail.exec(line);
    if (vitest) { currentFile = undefined; suiteIndex = undefined; record(i, vitest[1], vitest[2].trim(), prefix); continue; }
    const suite = suiteFail.exec(line);
    if (suite) {
      currentFile = suite[1];
      suiteIndex = i;
      // A suite that failed to run has no ● test below it; report it here.
      // Jest's FAIL <file> is followed by ● tests, handled when they appear.
      let hasTest = false, hasError = false;
      for (let j = i + 1; j < Math.min(i + 21, all.length) && stream(all[j]) === prefix; j++) {
        const next = lineAt(j);
        if (blockEnd(next)) break;
        if (jestTest.test(next) && !/^● Console/.test(next)) { hasTest = true; break; }
        if (/^(?:AssertionError\b|Error:|TypeError:|ReferenceError:|Cannot find|FAIL\s)/.test(next)) hasError = true;
      }
      if (!hasTest && hasError) record(i, suite[1], suite[1], prefix);
      continue;
    }
    if (blockEnd(line)) { currentFile = undefined; suiteIndex = undefined; continue; }
    const jest = jestTest.exec(line);
    if (jest && currentFile && !/^Console\b/.test(jest[1])) {
      const finding = record(i, currentFile, jest[1].replaceAll(' › ', ' > ').trim(), prefix);
      if (suiteIndex !== undefined && !results.has(suiteIndex)) results.set(suiteIndex, {duplicateOf: finding});
      suiteIndex = undefined;
    }
  }
  return results;
}
