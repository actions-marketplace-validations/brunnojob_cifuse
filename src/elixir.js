const annotation = /^##\[error\]\s*/;
const compileLine = /^\*\* \((CompileError|SyntaxError|TokenMissingError|MismatchedDelimiterError)\) (?:(?:invalid syntax found|token missing|mismatched delimiter found) on )?((?:[A-Za-z]:)?[^\s:]+\.exs?)(?::(\d+)(?::(\d+))?)?:?(?: (\S.*))?$/;
const errorLine = /^error: (\S.*)$/;
const errorSite = /^└─ ((?:[A-Za-z]:)?[^\s:]+\.exs?):(\d+)(?::(\d+))?(?::\s.*)?$/;
const header = /^\d+\) ((?:test|doctest|property) .+ \([A-Z][\w.]*\))$/;
const location = /^((?:[A-Za-z]:)?[^\s:]+\.exs?):(\d+)$/;
const exception = /^\*\* \(([A-Z][\w.]*)\) (\S.*)$/;
const ending = /^(?:Finished in |\d+ (?:doctests?|properties|tests?), \d+ failures?\b|Randomized with seed \d+)/;
const normalize = value => value.replaceAll('\\', '/').replace(/^\.\//, '');
const broad = ['generic-error', 'test-failure'];

// Reads Mix compile errors and ExUnit failures. Signatures omit line numbers so moved tests stay in baselines.
export function elixirReader(all, {clean, stream, classify, signatureFor, rules}) {
  const results = new Map();
  const compileRule = rules.find(rule => rule.id === 'elixir-compile-error');
  const testRule = rules.find(rule => rule.id === 'test-failure');
  const known = new Map();
  const lineAt = i => i >= 0 && i < all.length ? clean(all[i]).replace(annotation, '') : '';
  for (let i = 0; i < all.length; i++) {
    const raw = lineAt(i);
    const build = compileLine.exec(raw);
    if (build) {
      const path = normalize(build[2]), place = path + (build[3] ? ':' + build[3] + (build[4] ? ':' + build[4] : '') : '');
      const prefix = stream(all[i]);
      let message = build[5], messageIndex;
      if (!build[3] && /^cannot compile\b/.test(message) && known.has(prefix + path)) {
        results.set(i, {duplicateOf: known.get(prefix + path)});
        continue;
      }
      if (build[3] && !message) {
        // Elixir 1.15+ prints the message on the next `error:` line.
        for (let j = i + 1; j < Math.min(i + 7, all.length) && stream(all[j]) === prefix; j++) {
          const next = errorLine.exec(lineAt(j));
          if (next) { message = next[1]; messageIndex = j; break; }
        }
      }
      const detail = `${build[1]}: ${message ?? build[0].replace(/^.*?\) /, '').replace(/ on .*$/, '')}`;
      const finding = {rule: compileRule, code: null, path,
        evidence: `${place} ${detail}`, signature: signatureFor(`${compileRule.id}:${path}`, detail)};
      results.set(i, finding);
      if (messageIndex !== undefined) results.set(messageIndex, {duplicateOf: finding});
      known.set(prefix + path, finding);
      continue;
    }
    const diagnostic = errorLine.exec(raw);
    if (diagnostic && !results.has(i)) {
      const prefix = stream(all[i]);
      for (let j = i + 1; j < Math.min(i + 13, all.length) && stream(all[j]) === prefix; j++) {
        const detail = lineAt(j);
        if (errorLine.test(detail) || detail.startsWith('**')) break;
        const site = errorSite.exec(detail);
        if (!site) continue;
        const path = normalize(site[1]), text = `CompileError: ${diagnostic[1]}`;
        const finding = {rule: compileRule, code: null, path,
          evidence: `${path}:${site[2]}${site[3] ? ':' + site[3] : ''} ${text}`,
          signature: signatureFor(`${compileRule.id}:${path}`, text)};
        results.set(i, finding);
        known.set(prefix + path, finding);
        break;
      }
      continue;
    }
    const name = header.exec(raw);
    const place = name && location.exec(lineAt(i + 1));
    if (!place || stream(all[i + 1]) !== stream(all[i])) continue;
    const prefix = stream(all[i]);
    let message, messageIndex;
    const extras = [];
    for (let j = i + 2; j < Math.min(i + 22, all.length) && stream(all[j]) === prefix; j++) {
      const detail = lineAt(j);
      if (header.test(detail) || ending.test(detail) || /^stacktrace:$/.test(detail)) break;
      const thrown = exception.exec(detail);
      const text = thrown ? `(${thrown[1]}) ${thrown[2]}` : detail;
      if (/^code:/.test(text) && broad.includes(classify(text).rule?.id)) extras.push(j);
      if (!message && text && !/^(?:code|left|right|doctest|arguments?):/.test(text)) { message = text; messageIndex = j; }
    }
    const path = normalize(place[1]), detail = name[1] + (message ? ': ' + message : '');
    const finding = {rule: testRule, code: null, path,
      evidence: `${path}:${place[2]} ${detail}`, signature: signatureFor(`${testRule.id}:${path}`, detail)};
    results.set(i, finding);
    if (messageIndex !== undefined && broad.includes(classify(message).rule?.id)) extras.push(messageIndex);
    for (const index of extras) results.set(index, {duplicateOf: finding});
  }
  return results;
}
