const annotation = /^##\[error\]\s*/;

const diagnostic = /^((?:[A-Za-z]:[\\/])?[^:\r\n]+\.swift):(\d+):(\d+):\s*error:\s*(\S.*)$/i;

const buildFailed = /^\*\*\s*BUILD FAILED\s*\*\*$/;

export function swiftReader() {
  return cleanLine => {
    const line = cleanLine.replace(annotation, '');

    if (buildFailed.test(line)) {
      return {
        detail: 'Swift build failed',
        evidence: line
      };
    }

    const match = diagnostic.exec(line);
    if (!match) return undefined;

    const path = match[1].replaceAll('\\', '/').replace(/^\.\//, '');
    const lineNumber = Number(match[2]);
    const column = Number(match[3]);
    const message = match[4];

    if (
      !path ||
      path.length > 1200 ||
      !Number.isSafeInteger(lineNumber) ||
      lineNumber < 1 ||
      !Number.isSafeInteger(column) ||
      column < 1
    ) return undefined;

    return {
      path,
      line: lineNumber,
      column,
      detail: message,
      evidence: `${path}:${lineNumber}:${column} ${message}`
    };
  };
}