// Kotlin compiler output has used both file: URI and plain source paths, and
// both :line:column and : (line, column): positions across versions.
const path = String.raw`((?:file:///(?:[A-Za-z]:/)?|[A-Za-z]:[\\/])?[^:\r\n]+?\.kts?)`;
const diagnostic = new RegExp(String.raw`^(?:##\[error\][ \t]*)?e:[ \t]+${path}:(?:(\d+):(\d+)(?::[ \t]*|[ \t]+)|[ \t]*\((\d+),[ \t]*(\d+)\):[ \t]*)(\S.*)$`);

export function kotlinDiagnostic(text) {
  const match = diagnostic.exec(text);
  if (!match) return;
  let path = match[1];
  if (path.startsWith('file:///')) {
    // Decode local file URIs, not remote URLs or encoded path separators.
    if (/%(?:2f|5c)/i.test(path)) return;
    try {
      path = decodeURIComponent(path.slice(7)).replace(/^\/([A-Za-z]:\/)/, '$1');
    } catch {
      return;
    }
  }
  path = path.replaceAll('\\', '/').replace(/^\.\//, '');
  const line = Number(match[2] ?? match[4]), column = Number(match[3] ?? match[5]);
  if (!path || path.length>1200 || /[\x00-\x1f\x7f]/.test(path) ||
      !Number.isSafeInteger(line) || line<1 || !Number.isSafeInteger(column) || column<1) return;
  return {path, line, column, message:match[6]};
}
