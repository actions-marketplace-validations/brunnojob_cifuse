const annotation = /^##\[error\]\s*/;
const rubyFile = /(?:^|\/)(?:[^/\s:]+\.(?:rb|rake|gemspec|ru)|Gemfile|Rakefile|Guardfile|Capfile|Podfile|Vagrantfile|Dangerfile|Fastfile)$/;
const rubocopLine = /^((?:[A-Za-z]:)?[^:\r\n]+):(\d+):(\d+): ([CRWEF]): (\[Correctable\] |\[Corrected\] )?([A-Z][A-Za-z0-9]*(?:\/[A-Z][A-Za-z0-9_]*)+): (\S.*)$/;
const failuresStart = /^Failures:$/;
const failedExamplesStart = /^Failed examples:$/;
const rspecEnd = /^(?:Finished in |Pending:|Failed examples:$|Failures:$|\d+ examples?, \d+ failures?\b|Top \d+ slowest examples\b|Randomized with seed \d+)/;
const blockBoundary = /^(?:FAIL\s|PASS\s|ERROR:|FATAL:|Process completed with exit code|\$\s)/;
const rspecHeader = /^(\d+)\) (\S.*)$/;
const failureError = /^(?:\d+\.\d+\)\s+)?Failure\/Error:\s*(.*)$/;
const subFailure = /^\d+\.\d+\)\s+Failure\/Error:/;
const loadErrorHeader = /^An error occurred while loading ((?:[A-Za-z]:)?[^:\r\n]+?\.rb)\.$/;
const backtraceFrame = /^# ((?:[A-Za-z]:)?[^:\r\n]+?\.rb):(\d+)(?::in\b.*)?$/;
const rspecSummary = /^rspec (?:'([^']+)'|"([^"]+)"|(\S+))(?:\s+#\s+(.+))?$/;
const rspecTarget = /^((?:[A-Za-z]:)?[^:\r\n[\]]+\.rb)(?::(\d+)|\[(\d+(?::\d+)*)\])$/;
const exceptionHeader = /^[A-Z][A-Za-z0-9]*(?:::[A-Z][A-Za-z0-9]*)*:$/;
const externalFrame = /(?:^|\/)(?:gems|ruby|bundler)\/|(?:^|\/)vendor\/bundle\//i;
const specFile = /(?:^|\/)spec\/|_spec\.rb$/;
const ignorableDetail = /^(?:Got \d+ failures?:|\(compared using |Diff:|@@ |# )/;

const normalize = path => path.replaceAll('\\', '/').replace(/^\.\//, '');
const validRubyPath = path => rubyFile.test(path) && (!/\s/.test(path) || /^(?:\/|[A-Za-z]:\/)/.test(path));
const exampleSignature = (ruleId, path, label) => `${ruleId}:${JSON.stringify([path ?? '', label.replace(/\s+/g, ' ').toLowerCase()])}`;

function parseRubocop(line, lintRule, signatureFor) {
  const match = rubocopLine.exec(line);
  if (!match || match[5] === '[Corrected] ') return;
  const path = normalize(match[1]);
  if (!validRubyPath(path)) return;
  const code = match[6], detail = `${code}: ${match[7]}`;
  return {
    rule: lintRule,
    code,
    path,
    evidence: `${path}:${match[2]}:${match[3]} ${detail}`,
    signature: signatureFor(`${lintRule.id}:${path}`, detail)
  };
}

function parseFailureBlock(all, start, prefix, lineAt, stream, classify) {
  let hasMarker = false, expr, expected, got, pendingExc, message, messageIndex;
  let firstSite, ownSite, specSite;
  const sites = new Set(), paths = new Set(), broadLines = [];
  for (let j = start + 1; j < Math.min(start + 81, all.length) && stream(all[j]) === prefix; j++) {
    const detail = lineAt(j);
    if (rspecHeader.test(detail) || rspecEnd.test(detail) || rubocopLine.test(detail) || blockBoundary.test(detail)) break;
    if (firstSite && !detail && !subFailure.test(lineAt(j + 1))) break;
    if (!detail) continue;

    const frame = backtraceFrame.exec(detail);
    if (frame) {
      hasMarker = true;
      const path = normalize(frame[1]), site = {path, line: frame[2]};
      sites.add(`${path}:${frame[2]}`);
      paths.add(path);
      firstSite ??= site;
      if (!externalFrame.test(path)) {
        ownSite ??= site;
        if (specFile.test(path)) specSite ??= site;
      }
      continue;
    }

    const fe = failureError.exec(detail);
    if (fe) {
      hasMarker = true;
      if (!expr && fe[1]) expr = fe[1];
      if (['generic-error', 'test-failure'].includes(classify(detail).rule?.id)) broadLines.push(j);
      continue;
    }

    if (message || ignorableDetail.test(detail)) continue;

    if (!expected && detail.startsWith('expected:')) { expected = detail; messageIndex = j; continue; }
    if (expected && !got && detail.startsWith('got:')) {
      got = detail;
      message = `${expected}, ${got}`;
      if (['generic-error', 'test-failure'].includes(classify(detail).rule?.id)) broadLines.push(j);
      continue;
    }
    if (pendingExc) {
      message = `${pendingExc} ${detail}`;
      if (['generic-error', 'test-failure'].includes(classify(detail).rule?.id)) broadLines.push(j);
      pendingExc = undefined;
      continue;
    }
    if (exceptionHeader.test(detail)) {
      pendingExc = detail;
      if (['generic-error', 'test-failure'].includes(classify(detail).rule?.id)) broadLines.push(j);
      continue;
    }
    if (expected) { message = expected; expected = undefined; continue; }
    message = detail;
    if (['generic-error', 'test-failure'].includes(classify(detail).rule?.id)) broadLines.push(j);
  }
  if (!hasMarker) return;
  if (expected && messageIndex !== undefined && ['generic-error', 'test-failure'].includes(classify(expected).rule?.id)) {
    broadLines.push(messageIndex);
  }
  message ??= pendingExc ? pendingExc.slice(0, -1) : expected ?? expr;
  const site = specSite ?? ownSite ?? firstSite;
  return {site, message, sites, paths, broadLines};
}

function indexEntry(map, key, entry) {
  let queue = map.get(key);
  if (!queue) { queue = {items: [], head: 0}; map.set(key, queue); }
  queue.items.push(entry);
}

function takeMatching(map, key, predicate) {
  const queue = map.get(key);
  if (!queue) return;
  while (queue.head < queue.items.length && queue.items[queue.head].used) queue.head++;
  for (let k = queue.head; k < queue.items.length; k++) {
    const entry = queue.items[k];
    if (!entry.used && predicate(entry)) {
      entry.used = true;
      if (k === queue.head) queue.head++;
      return entry;
    }
  }
}

// Reads RuboCop offenses and RSpec failures from one log. Signatures omit line and column numbers
// so moved offenses and specs stay unchanged in baselines.
export function rubyReader(all, {clean, stream, classify, signatureFor, rules}) {
  const results = new Map();
  const lintRule = rules.find(rule => rule.id === 'lint-error');
  const testRule = rules.find(rule => rule.id === 'test-failure');
  const lineAt = i => i >= 0 && i < all.length ? clean(all[i]).replace(annotation, '') : '';
  let inFailures = false, inFailedExamples = false, failedExamplesLine, currentStream;
  let bySite = new Map(), byDesc = new Map();
  const resetRun = () => { bySite = new Map(); byDesc = new Map(); };

  for (let i = 0; i < all.length; i++) {
    const prefix = stream(all[i]);
    if (prefix !== currentStream) {
      currentStream = prefix;
      inFailures = false;
      inFailedExamples = false;
      failedExamplesLine = undefined;
      resetRun();
    }
    const line = lineAt(i);

    const lint = parseRubocop(line, lintRule, signatureFor);
    if (lint) {
      results.set(i, lint);
      inFailures = false;
      inFailedExamples = false;
      continue;
    }

    if (failuresStart.test(line)) {
      inFailures = true;
      inFailedExamples = false;
      failedExamplesLine = undefined;
      resetRun();
      continue;
    }
    if (failedExamplesStart.test(line)) {
      inFailures = false;
      inFailedExamples = true;
      failedExamplesLine = i;
      continue;
    }
    if (rspecEnd.test(line)) {
      inFailures = false;
      inFailedExamples = false;
      continue;
    }

    const loadErr = loadErrorHeader.exec(line);
    if (loadErr) {
      const path = normalize(loadErr[1]);
      const block = parseFailureBlock(all, i, prefix, lineAt, stream, classify);
      if (block) {
        const site = block.site ?? {path};
        const detail = block.message ? `Load failure: ${block.message}` : `Failed to load ${path}`;
        const place = site.line ? `${site.path}:${site.line}` : site.path;
        const finding = {
          rule: testRule,
          code: null,
          path: site.path,
          evidence: `${place} ${detail}`,
          signature: signatureFor(`${testRule.id}:${site.path}`, detail)
        };
        results.set(i, finding);
        for (const index of block.broadLines) results.set(index, {duplicateOf: finding});
      }
      continue;
    }

    const header = inFailures && rspecHeader.exec(line);
    if (header) {
      const block = parseFailureBlock(all, i, prefix, lineAt, stream, classify);
      if (block) {
        const desc = header[2];
        const detail = block.message ? `${desc}: ${block.message}` : desc;
        const path = block.site?.path;
        const finding = {
          rule: testRule,
          code: null,
          path,
          evidence: (block.site ? `${block.site.path}:${block.site.line} ` : '') + detail,
          signature: exampleSignature(testRule.id, path, desc)
        };
        results.set(i, finding);
        for (const index of block.broadLines) results.set(index, {duplicateOf: finding});
        const entry = {finding, desc, paths: block.paths, used: false};
        for (const siteKey of block.sites) indexEntry(bySite, siteKey, entry);
        indexEntry(byDesc, desc, entry);
      }
      continue;
    }

    const summary = rspecSummary.exec(line);
    if (summary) {
      const target = rspecTarget.exec(summary[1] ?? summary[2] ?? summary[3]);
      const desc = summary[4];
      if (!target || (!desc && !inFailedExamples)) continue;
      const path = normalize(target[1]);
      if (!validRubyPath(path)) continue;
      const lineNo = target[2], exampleId = target[3];
      const siteKey = lineNo ? `${path}:${lineNo}` : undefined;
      const prior = (siteKey && takeMatching(bySite, siteKey, entry => !desc || entry.desc === desc))
        ?? (desc && takeMatching(byDesc, desc, entry => !entry.paths.size || entry.paths.has(path)));
      let finding;
      if (prior) {
        finding = prior.finding;
        results.set(i, {duplicateOf: finding});
      } else {
        const place = lineNo ? `${path}:${lineNo}` : `${path}[${exampleId}]`;
        const label = desc || (exampleId ? `[${exampleId}]` : path);
        finding = {
          rule: testRule,
          code: null,
          path,
          evidence: desc ? `${place} ${desc}` : place,
          signature: exampleSignature(testRule.id, path, label)
        };
        results.set(i, finding);
      }
      if (failedExamplesLine !== undefined) {
        results.set(failedExamplesLine, {duplicateOf: finding});
        failedExamplesLine = undefined;
      }
      continue;
    }

    if (inFailedExamples && line) inFailedExamples = false;
  }
  return results;
}
