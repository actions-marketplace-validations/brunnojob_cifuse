// Read the numbered failure blocks of Playwright's list/line reporters and
// Cypress's default Mocha-style output. Progress and summary lines are not
// independent findings; keep only the first reason with the named test.
const playwright = /^(?:\d+\)\s+)?\[([^\]]+)\]\s+›\s+(.+?\.(?:[cm]?[jt]sx?)):(\d+):(\d+)\s+›\s+(.+?)\s*─+$/;
// Without configured projects, Playwright starts the title with the file.
const numberedPlaywright = /^\d+\)\s+(?:\[([^\]]+)\]\s+›\s+)?(.+?\.(?:[cm]?[jt]sx?)):(\d+):(\d+)\s+›\s+(.+?)(?:\s*─+)?$/;
const cypressSpec = /^Running:\s+(.+?\.(?:[cm]?[jt]sx?))\s+\(\d+ of \d+\)$/;
const cypressTitle = /^\d+\)\s+(.+)$/;
const cypressAttempt = /^\(?Attempt (\d+) of \d+\)?\s+(.+)$/i;
const retry = /^Retry #(\d+)\s*─*$/;
const reason = /^(?:TimeoutError:|AssertionError:|Error:\s+expect\(|Test timeout of \d+ms exceeded\.|Error:\s+Timed out)/;
const assertionDetail = /^(?:Expected:|Received:|Expected string:|Received string:|Expected pattern:|Received value:)/;
const end = /^(?:\d+ (?:failed|passed|flaky|skipped|did not run)\b|\((?:Results|Run Finished)\)|Running:|─{4,}|Process completed with exit code\b)/;
const normalize = path => path.replaceAll('\\', '/').replace(/^\.\//, '');

export function e2eReader(all, {clean, signatureFor, rules, stream}) {
  const results = new Map(), rule = rules.find(entry => entry.id === 'e2e-failure');
  let block, spec, retries = new Map(), previousStream;
  function finish() {
    if (block?.reasons.length) {
      const {runner, path, position, title, index, reasons, duplicate} = block;
      let count = block.retries;
      if (runner === 'Cypress') {
        // Only attach a retry to the corresponding test. Cypress's attempt
        // rows can omit the containing suite, so accept a unique suffix.
        if (retries.size) {
          const delimiter = ' › ';
          let matched = retries.get(title);
          // Search the original title so adjacent delimiters that share a
          // space are also considered, just as with endsWith().
          for (let separator = title.indexOf(delimiter); separator >= 0;
            separator = title.indexOf(delimiter, separator + 1)) {
            const candidate = retries.get(title.slice(separator + delimiter.length));
            if (candidate === undefined) continue;
            if (matched !== undefined) { matched = undefined; break; }
            matched = candidate;
          }
          if (matched !== undefined) count = Math.max(count, matched);
        }
      }
      const finding = {
        rule, code: null, path,
        evidence: `${runner} ${position ?? path} › ${title}: ${reasons[0]} (retries: ${count})`,
        signature: signatureFor(rule.id + ':' + runner + ':' + path + ':' + title, '')
      };
      for (const row of duplicate) results.set(row, {duplicateOf: finding});
      results.set(index, finding);
    }
    block = undefined;
  }
  for (let index = 0; index < all.length; index++) {
    const line = clean(all[index]), key = stream(all[index]);
    if (key !== previousStream) {
      finish();
      spec = undefined;
      retries = new Map();
      previousStream = key;
    }
    const pw = playwright.exec(line) ?? numberedPlaywright.exec(line);
    if (pw) {
      finish();
      const [, project, file, row, column, name] = pw, path = normalize(file);
      spec = undefined;
      block = {runner: 'Playwright', path, position: `${path}:${row}:${column}`, title: project ? `[${project}] › ${name}` : name,
        index, reasons: [], duplicate: [], retries: 0};
      continue;
    }
    const cy = cypressSpec.exec(line);
    if (cy) {
      finish();
      spec = normalize(cy[1]);
      retries = new Map();
      continue;
    }
    const attempt = spec && cypressAttempt.exec(line);
    if (attempt) {
      const n = Number(attempt[1]);
      retries.set(attempt[2], Math.max(retries.get(attempt[2]) ?? 0, n - 1));
      continue;
    }
    const title = spec && cypressTitle.exec(line);
    if (title) {
      finish();
      block = {runner: 'Cypress', path: spec, title: title[1].replace(/:$/, ''), index, reasons: [], duplicate: [], retries: 0, titleLines: 0};
      continue;
    }
    if (/^\((?:Results|Run Finished)\)/.test(line)) {
      finish();
      spec = undefined;
      retries = new Map();
      continue;
    }
    if (!block) continue;
    const retryMatch = block.runner === 'Playwright' && retry.exec(line);
    if (retryMatch) {
      block.retries = Math.max(block.retries, Number(retryMatch[1]));
      continue;
    }
    if (end.test(line)) {
      finish();
      continue;
    }
    if (reason.test(line)) {
      block.reasons.push(line);
      block.duplicate.push(index);
    } else if (block.reasons.length && assertionDetail.test(line)) {
      block.duplicate.push(index);
    } else if (block.runner === 'Cypress' && !block.reasons.length && line.endsWith(':') && block.titleLines < 8) {
      block.title += ' › ' + line.slice(0, -1);
      block.titleLines++;
    }
  }
  finish();
  return results;
}
