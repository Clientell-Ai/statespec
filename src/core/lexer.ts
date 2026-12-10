import type { Diagnostic, Loc } from './types';

export type TokKind = 'ident' | 'number' | 'date' | 'string' | 'punct' | 'eof';
export interface Token { kind: TokKind; text: string; line: number; col: number; start: number; end: number; bol: boolean; value?: string }

export function loc(t: Token, e: Token = t): Loc {
  return { line: t.line, col: t.col, length: t.line === e.line ? e.end - t.start : t.end - t.start, start: t.start, end: e.end };
}

export function mkDiag(file: string, src: string, severity: 'error' | 'warning' | 'info', code: string, message: string, l: { line: number; col: number; length: number }, details: string[] = []): Diagnostic {
  const lines = src.split(/\r?\n/);
  return { severity, code, message, file, line: l.line, col: l.col, length: Math.max(1, l.length), sourceLine: lines[l.line - 1] ?? '', details };
}

const PUNCT = '=:|(){},<>-+%[]';

export function lex(src: string, file: string, diags: Diagnostic[]): Token[] {
  const toks: Token[] = [];
  let i = 0, line = 1, lineStart = 0, bol = true;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '\n') { i++; line++; lineStart = i; bol = true; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
    if (c === '#') { while (i < n && src[i] !== '\n') i++; continue; }
    const col = i - lineStart + 1;
    if (c === '"') {
      let j = i + 1; let val = ''; let closed = false;
      while (j < n && src[j] !== '\n') {
        if (src[j] === '\\' && j + 1 < n) { val += src[j + 1]; j += 2; continue; }
        if (src[j] === '"') { closed = true; j++; break; }
        val += src[j]; j++;
      }
      if (!closed) diags.push(mkDiag(file, src, 'error', 'unterminated-string', 'Unterminated string. Close it with a double quote on the same line.', { line, col, length: j - i }));
      toks.push({ kind: 'string', text: src.slice(i, j), value: val, line, col, start: i, end: j, bol }); bol = false; i = j; continue;
    }
    if (/[0-9]/.test(c)) {
      const dm = /^\d{4}-\d{2}-\d{2}(?![0-9])/.exec(src.slice(i, i + 11));
      if (dm) { toks.push({ kind: 'date', text: dm[0], line, col, start: i, end: i + 10, bol }); bol = false; i += 10; continue; }
      let j = i; while (j < n && /[0-9]/.test(src[j])) j++;
      if (src[j] === '.' && /[0-9]/.test(src[j + 1] ?? '')) { j++; while (j < n && /[0-9]/.test(src[j])) j++; }
      toks.push({ kind: 'number', text: src.slice(i, j), line, col, start: i, end: j, bol }); bol = false; i = j; continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      for (;;) {
        while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
        if (src[j] === '.' && /[A-Za-z_]/.test(src[j + 1] ?? '')) { j++; continue; }
        break;
      }
      toks.push({ kind: 'ident', text: src.slice(i, j), line, col, start: i, end: j, bol }); bol = false; i = j; continue;
    }
    if (PUNCT.includes(c)) { toks.push({ kind: 'punct', text: c, line, col, start: i, end: i + 1, bol }); bol = false; i++; continue; }
    diags.push(mkDiag(file, src, 'error', 'unexpected-char', `Unexpected character "${c}".`, { line, col, length: 1 }));
    i++; bol = false;
  }
  toks.push({ kind: 'eof', text: '', line, col: i - lineStart + 1, start: n, end: n, bol: true });
  return toks;
}
