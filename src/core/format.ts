import type { Diagnostic } from './types';

export function basename(p: string): string { const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')); return i >= 0 ? p.slice(i + 1) : p; }

/** Render one diagnostic as: file:line:col, the source line, a caret line, then notes. */
export function formatDiagnostic(d: Diagnostic): string {
  const head = `${basename(d.file)}:${d.line}:${d.col}  `;
  const trimmed = d.sourceLine.trimStart();
  const indent = d.sourceLine.length - trimmed.length;
  const caretLen = Math.max(1, Math.min(d.length, Math.max(1, d.sourceLine.length - (d.col - 1))));
  const lines = [head + trimmed.trimEnd(), ' '.repeat(Math.max(0, head.length + d.col - 1 - indent)) + '^'.repeat(caretLen)];
  lines.push(`  ${d.severity === 'error' ? '' : d.severity + ': '}${d.message}`);
  for (const x of d.details) lines.push(x === '' ? '' : `  ${x}`);
  return lines.join('\n');
}

export function formatDiagnostics(ds: Diagnostic[]): string { return ds.map(formatDiagnostic).join('\n\n'); }
