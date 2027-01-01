const annotation = /^##\[error\]\s*/;
// MSBuild ends each line with the project, and its log can start each line with a node number.
const compilerError = /^(?:\d+>)?(?:((?:[A-Za-z]:)?[^:]+?\.cs)\((\d+)(?:,(\d+))?(?:,\d+,\d+)?\)|CSC) ?: error ([A-Z]+\d+): (\S.*)$/i;
const project = /\s\[[^\[\]]+proj(?:::[^\[\]]+)?\]$/;
const summaryStart = /^Build FAILED\.$/;
const summaryEnd = /^\d+ Error\(s\)$/;
const duration = String.raw`\[(?:< )?\d+ (?:ms|s|m|h)(?: \d+ (?:ms|s|m))*\]`;
const failedTest = new RegExp(String.raw`^Failed (\S.*?)(?: ${duration})?$`);
const testLine = new RegExp(String.raw`^(?:(?:Failed|Passed|Skipped) \S.* ${duration}|(?:Failed|Passed)! .*|Test Run \w+\.)$`);
const framePosition = /:line (\d+)$/;
// Libraries built with deterministic paths report their own source files below /_/.
const libraryPath = /^\/_\d*\//;

const normalize = path => path.replaceAll('\\', '/').replace(/^\.\//, '');

function stackPosition(text) {
  const line = framePosition.exec(text)?.[1], start = text.indexOf(' in ');
  if (!line || !text.startsWith('at ') || start < 0) return;
  const path = normalize(text.slice(start + 4, -`:line ${line}`.length));
  return libraryPath.test(path) ? undefined : {path, line};
}

// Reads C# compiler errors and the failed tests of `dotnet test` from one log. The signature leaves
// out the position, so an error that only moved stays the same finding.
export function dotnetReader(all, {clean, stream, classify, signatureFor, rules}) {
  const results = new Map();
  const compilerRule = rules.find(rule => rule.id === 'dotnet-compilation');
  const testRule = rules.find(rule => rule.id === 'test-failure');
  const lineAt = i => clean(all[i]).replace(annotation, '');
  let summary = false, seen = new Map(), currentStream;
  for (let i = 0; i < all.length; i++) {
    const prefix = stream(all[i]);
    if (prefix !== currentStream) { currentStream = prefix; summary = false; seen = new Map(); }
    const line = lineAt(i);
    if (summaryStart.test(line)) { summary = true; continue; }
    if (summaryEnd.test(line)) { summary = false; seen = new Map(); continue; }

    const compiler = compilerError.exec(line);
    if (compiler) {
      const key = line.replace(/^\d+>/, '');
      // MSBuild prints every error again below "Build FAILED.".
      if (summary && seen.has(key)) {
        results.set(i, {duplicateOf: seen.get(key)});
        continue;
      }
      const code = compiler[4].toUpperCase(), detail = compiler[5].replace(project, '');
      const path = compiler[1] && normalize(compiler[1]);
      const position = path ? [path, compiler[2], compiler[3]].filter(Boolean).join(':') + ' ' : '';
      const finding = {rule: compilerRule, code, path, evidence: `${position}${code}: ${detail}`,
        signature: signatureFor(`${compilerRule.id}:${code}`, detail)};
      results.set(i, finding);
      seen.set(key, finding);
      continue;
    }

    const name = failedTest.exec(line)?.[1];
    if (!name) continue;
    let message, messageIndex, site, heading = false;
    for (let j = i + 1; j < Math.min(i + 81, all.length) && stream(all[j]) === prefix; j++) {
      const text = lineAt(j);
      if (testLine.test(text)) break;
      if (text === 'Error Message:') heading = true;
      else if (heading && !message && text) {
        message = text;
        messageIndex = j;
      } else if (message && (site = stackPosition(text))) break;
    }
    // Other tools print "Failed ..." too. Only the test platform puts this heading below it.
    if (!message) continue;
    const detail = `${name}: ${message}`;
    const finding = {rule: testRule, code: null, path: site?.path,
      evidence: (site ? `${site.path}:${site.line} ` : '') + detail,
      signature: signatureFor(testRule.id, detail)};
    results.set(i, finding);
    // The message belongs to this test. Keep a more specific diagnosis of it.
    if (['generic-error', 'test-failure'].includes(classify(message).rule?.id))
      results.set(messageIndex, {duplicateOf: finding});
  }
  return results;
}
