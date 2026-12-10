import { XMLParser } from 'fast-xml-parser';

const parser = new XMLParser({ ignoreAttributes: true, parseTagValue: false, parseAttributeValue: false, trimValues: true, processEntities: true });

/** Parse XML text. Returns null when the text is not well-formed XML. */
export function parseXml(content: string): Record<string, any> | null {
  try {
    if (!/^\s*(<\?xml|<)/.test(content)) return null;
    return parser.parse(content) as Record<string, any>;
  } catch { return null; }
}

/** Normalise a value that may be missing, a single item or a list into a list. */
export function arr<T = any>(x: T | T[] | undefined | null): T[] {
  if (x === undefined || x === null || x === '') return [];
  return Array.isArray(x) ? x : [x];
}

export function str(x: unknown): string { return typeof x === 'string' ? x : typeof x === 'number' || typeof x === 'boolean' ? String(x) : ''; }
