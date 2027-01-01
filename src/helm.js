// Helm template locations are chart-relative; YAML parse line numbers refer to
// rendered YAML and must not be used as source-template line numbers.
const templateError = /^Error:\s+template:\s+(\S+\/templates\/\S+?):(\d+)(?::(\d+))?:\s+(\S.*)$/i;
const executionError = /^Error:\s+execution error at \((\S+\/templates\/\S+?):(\d+)(?::(\d+))?\):\s+(\S.*)$/i;
const yamlParseError = /^Error:\s+YAML parse error on (\S+\/templates\/\S+?):\s+(\S.*)$/i;
const lintError = /^\[ERROR\]\s+(templates\/[^:\s]*|values[^:\s]*\.ya?ml):\s+(\S.*)$/;
const kubectlValidation = /^error:\s+error validating "([^"\r\n]+\.ya?ml)":\s+(\S.*)$/i;
const kubectlParsing = /^error:\s+error parsing ([^:\r\n]+\.ya?ml):\s+(\S.*)$/i;
const schemaError = /^Error:\s+values don't meet the specifications of the schema\(s\) in the following chart\(s\):$/i;

export function helmDiagnostic(line) {
  const text = line.replace(/^##\[error\]\s*/, '');
  const pos = templateError.exec(text) ?? executionError.exec(text);
  if (pos) {
    const [, path, row, col, detail] = pos;
    const line = Number(row), column = col ? Number(col) : null;
    if (!Number.isSafeInteger(line) || line < 1 ||
        (column !== null && (!Number.isSafeInteger(column) || column < 1))) return;
    return {path, line, column, detail, evidence: text};
  }
  const lint = lintError.exec(text);
  if (lint && /^(?:template:|execution error at \()/i.test(lint[2])) {
    const nested = helmDiagnostic('Error: ' + lint[2]);
    if (nested) return {...nested, evidence: text};
  }
  const match = yamlParseError.exec(text) ?? lint ??
    kubectlValidation.exec(text) ?? kubectlParsing.exec(text);
  if (match) {
    const [, path, detail] = match;
    return {path, detail, evidence: text};
  }
  if (schemaError.test(text)) return {detail: text, evidence: text, schema: true};
}
