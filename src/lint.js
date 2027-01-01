const annotation = /^##\[(?:error|warning)\]\s*/;
const eslintRow = /^(\d+):(\d+)\s+(error|warning)\s+(?=\S)/;
const eslintRule = /^@?[a-z][\w.-]*(?:\/[\w.-]+)*$/i;
const biomeRule = /(?:^|\s)(lint\/[\w/-]+)\s/;
const pythonFile = String.raw`((?:[A-Za-z]:)?[^:\r\n]+\.pyi?):(\d+):(\d+)`;
const pythonRow = new RegExp(`^${pythonFile}: (.+)$`);
const ruffPlace = new RegExp(`^--> ${pythonFile}$`);
const pythonError = /^([A-Z]{1,6}\d{1,4}(?!:)|invalid-syntax|SyntaxError):? (?:\[\*\] )?(\S.*)$/;

const normalize = path => path.replaceAll('\\', '/').replace(/^\.\//, '');

// The detail identifies the error in a baseline together with the path. It has no position, so an
// error that only moved stays the same.
function problem(code, path, place, message) {
  const detail = (code ? code + ': ' : '') + message;
  return {code, path, detail, evidence: (place ? place + ' ' : '') + detail};
}

// ESLint prints the file alone on a line, then one row per problem.
function eslintFile(line) {
  if (!/\.\w+$/.test(line)) return;
  if (/^(?:[A-Za-z]:)?[\\/]/.test(line) || /^[^\s\\/]+[\\/]\S+$/.test(line)) return normalize(line);
}

function eslintProblem(row, line, path) {
  const text = line.slice(row[0].length);
  // Columns are two spaces apart. A parsing error has no rule in the last one.
  const gap = text.lastIndexOf('  ');
  const last = gap < 0 ? '' : text.slice(gap + 2);
  const code = !text.startsWith('Parsing error:') && eslintRule.test(last) ? last : null;
  return problem(code, path, `${path}:${row[1]}:${row[2]}`, code ? text.slice(0, gap).trimEnd() : text);
}

// Some rules, such as those of React Compiler, print a message of many lines. The rule is then at
// the end of the last one, before the next row, the next file or the total.
function messageEnd(all, index, clean) {
  let last = '';
  const limit = Math.min(all.length, index + 100);
  for (let i = index + 1; i < limit; i++) {
    const line = clean(all[i]).replace(annotation, '');
    if (eslintRow.test(line) || eslintFile(line) || /^✖ \d+ problems? \(/.test(line)) {
      const rule = last.slice(last.lastIndexOf('  ') + 2);
      return last.includes('  ') && eslintRule.test(rule) ? {rule, next: i} : undefined;
    }
    if (line) last = line;
  }
}

// Biome prints "file:line:column lint/group/rule ━━━" and the message below it:
// "×" marks an error, "!" a warning and "i" an information.
function biomeProblem(line, following) {
  const rule = biomeRule.exec(line);
  const message = rule && /^×\s+(.+)$/.exec(following.find(Boolean) ?? '')?.[1];
  if (!message) return;
  const place = normalize(line.slice(0, rule.index).trim());
  return problem(rule[1], place.replace(/:\d+:\d+$/, '') || undefined, place, message);
}

// Flake8 and the concise output of Ruff print "file:line:column: code message". The full output of
// Ruff prints "code message" and the file on the next line. "[*]" only marks an available fix.
function pythonProblem(line, following) {
  const row = pythonRow.exec(line);
  const place = row ?? ruffPlace.exec(following);
  const error = place && pythonError.exec(row ? row[4] : line);
  if (!error) return;
  const [, code, message] = error;
  const path = normalize(place[1]);
  return problem(code, path, `${path}:${place[2]}:${place[3]}`, message);
}

// Call the returned function for every line of one log, in order.
export function lintReader(all, clean) {
  let file, next = 0;
  return (cleanLine, index) => {
    const line = cleanLine.replace(annotation, '');
    const row = eslintRow.exec(line);
    if (row) {
      if (!file) return;
      let found = eslintProblem(row, line, file);
      if (!found.code && !found.detail.startsWith('Parsing error:')) {
        const end = messageEnd(all, index, clean);
        if (end) {
          next = end.next;
          found = problem(end.rule, file, `${file}:${row[1]}:${row[2]}`, found.detail);
        }
      }
      return row[3] === 'error' ? found : {warning: true};
    }
    if (index < next) return;
    file = eslintFile(line);
    if (line.endsWith('━')) return biomeProblem(line, all.slice(index + 1, index + 4).map(clean));
    return pythonProblem(line, clean(all[index + 1] ?? ''));
  };
}
