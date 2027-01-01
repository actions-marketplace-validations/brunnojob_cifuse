const header = /^\d+\) ((?:[A-Za-z_\x80-\uffff][\w\x80-\uffff]*\\)*[A-Za-z_\x80-\uffff][\w\x80-\uffff]*::[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)(?: with data set .+)?$/;
const total = /^There (?:was|were) \d+ (?:failure|error)s?:$/;
const ending = /^(?:FAILURES!|ERRORS!|OK \(|Tests:|Time:|PHPUnit\b)/;
const location = /^((?:[A-Za-z]:)?[^\s:]+\.php):(\d+)$/i;
const tableHeader = /^Line\s+((?:[A-Za-z]:)?[^\s:]+\.php)$/i;
const separator = /^-{2,}(?:\s+-{2,})+$/;
const row = /^(\d+)\s+(\S.*)$/;
const normalize = value => value.replaceAll('\\', '/').replace(/^\.\//, '');
const vendor = /(?:^|\/)vendor\//i;
const annotation = /^##\[error\]\s*/;

export function phpReader(all, {clean, stream, classify, signatureFor, rules}) {
  const results = new Map();
  const unitRule = rules.find(rule => rule.id === 'phpunit-failure');
  const stanRule = rules.find(rule => rule.id === 'phpstan-analysis');
  const lineAt = i => i >= 0 && i < all.length ? clean(all[i]).replace(annotation, '') : '';
  let unit = false, table, currentStream;
  for (let i = 0; i < all.length; i++) {
    const prefix = stream(all[i]);
    if (prefix !== currentStream) { currentStream = prefix; unit = false; table = undefined; }
    const line = lineAt(i);
    if (total.test(line)) { unit = true; table = undefined; continue; }
    if (ending.test(line)) unit = false;
    const name = unit && header.exec(line);
    if (name) {
      let first, own, message, messageIndex;
      for (let j = i + 1; j < Math.min(i + 81, all.length) && stream(all[j]) === prefix; j++) {
        const detail = lineAt(j);
        if (header.test(detail) || ending.test(detail) || total.test(detail) || separator.test(detail)) break;
        const place = location.exec(detail);
        if (place) {
          const site = {path:normalize(place[1]), line:place[2]};
          first ??= site;
          if (!vendor.test(site.path)) own ??= site;
        } else if (!message && detail && !first) {
          message = detail;
          messageIndex = j;
        }
        // Once a stack has ended, do not absorb the next command's output.
        if (first && !detail) break;
      }
      const site = own ?? first;
      if (message || site) {
        const detail = name[1] + (message ? ': ' + message : '');
        const finding = {rule:unitRule, code:null, path:site?.path,
          evidence:(site ? `${site.path}:${site.line} ` : '') + detail,
          signature:signatureFor(unitRule.id,detail)};
        results.set(i,finding);
        // Only collapse the first assertion message. Keep specific diagnoses and other output.
        if (messageIndex !== undefined && /^Failed asserting\b/.test(message) &&
            ['generic-error','test-failure'].includes(classify(message).rule?.id)) {
          results.set(messageIndex,{duplicateOf:finding});
        }
      }
      continue;
    }
    const file = tableHeader.exec(line);
    if (file && separator.test(lineAt(i-1)) && separator.test(lineAt(i+1)) &&
        stream(all[i-1]) === prefix && stream(all[i+1]) === prefix) {
      table = normalize(file[1]);
      unit = false;
      i++;
      continue;
    }
    if (separator.test(line) || /^\[ERROR\]/.test(line) || !line) table = undefined;
    const diagnostic = table && row.exec(line);
    if (diagnostic) {
      const detail = diagnostic[2];
      results.set(i,{rule:stanRule,code:null,path:table,
        evidence:`${table}:${diagnostic[1]} ${detail}`,
        signature:signatureFor(stanRule.id,detail)});
    }
  }
  return results;
}
