/** US state data and strict token matching for names and labels. */
export const STATES: [string, string][] = [
  ['AL', 'Alabama'], ['AK', 'Alaska'], ['AZ', 'Arizona'], ['AR', 'Arkansas'], ['CA', 'California'], ['CO', 'Colorado'], ['CT', 'Connecticut'],
  ['DE', 'Delaware'], ['DC', 'District of Columbia'], ['FL', 'Florida'], ['GA', 'Georgia'], ['HI', 'Hawaii'], ['ID', 'Idaho'], ['IL', 'Illinois'],
  ['IN', 'Indiana'], ['IA', 'Iowa'], ['KS', 'Kansas'], ['KY', 'Kentucky'], ['LA', 'Louisiana'], ['ME', 'Maine'], ['MD', 'Maryland'],
  ['MA', 'Massachusetts'], ['MI', 'Michigan'], ['MN', 'Minnesota'], ['MS', 'Mississippi'], ['MO', 'Missouri'], ['MT', 'Montana'],
  ['NE', 'Nebraska'], ['NV', 'Nevada'], ['NH', 'New Hampshire'], ['NJ', 'New Jersey'], ['NM', 'New Mexico'], ['NY', 'New York'],
  ['NC', 'North Carolina'], ['ND', 'North Dakota'], ['OH', 'Ohio'], ['OK', 'Oklahoma'], ['OR', 'Oregon'], ['PA', 'Pennsylvania'],
  ['RI', 'Rhode Island'], ['SC', 'South Carolina'], ['SD', 'South Dakota'], ['TN', 'Tennessee'], ['TX', 'Texas'], ['UT', 'Utah'],
  ['VT', 'Vermont'], ['VA', 'Virginia'], ['WA', 'Washington'], ['WV', 'West Virginia'], ['WI', 'Wisconsin'], ['WY', 'Wyoming'],
  ['PR', 'Puerto Rico'], ['GU', 'Guam'], ['VI', 'Virgin Islands'], ['AS', 'American Samoa'], ['MP', 'Northern Mariana Islands']
];

export const CODE_TO_NAME = new Map(STATES);
const NAME_TO_CODE = new Map(STATES.map(([c, n]) => [n.toLowerCase(), c]));
/** Codes that are also common words or abbreviations. They count only with corroboration. */
export const AMBIGUOUS = new Set([
  'IN', 'OR', 'ME', 'OK', 'HI', 'ID', 'AS', 'DE', 'CO', 'PR', 'PA', 'MA', 'LA', 'AL', 'MS', 'MD', 'NE', 'AR', 'SC', 'VI', 'MP', 'GU', 'DC',
  // Healthcare: Veterans Affairs, nursing home, myocardial infarction, CT scan, treatment.
  'VA', 'NH', 'MI', 'CT', 'TX',
  // Other common tokens: month, mountain/metric ton, no charge, no date, standard deviation, Canada.
  'MO', 'MT', 'NC', 'ND', 'SD', 'CA'
]);

export interface Tok { text: string; /** state code when this token (or a run of tokens) is a state */ code?: string; via?: 'code' | 'name'; span?: number }

/** Strip a Salesforce suffix and split an API name or label into tokens (underscores, spaces, camel case, digits). */
export function tokenize(s: string): string[] {
  const stripped = s.replace(/__(c|mdt|r|e|x|b|share|history|feed)$/i, '');
  const out: string[] = [];
  for (const part of stripped.split(/[^A-Za-z0-9]+/)) {
    if (!part) continue;
    const m = part.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g);
    if (m) out.push(...m);
  }
  return out;
}

/** Find state tokens. Codes must be two capital letters as a whole token. Names match as whole words, longest first. */
export function markStates(s: string): Tok[] {
  const toks = tokenize(s);
  const out: Tok[] = [];
  for (let i = 0; i < toks.length;) {
    let matched = false;
    for (let n = Math.min(4, toks.length - i); n >= 1 && !matched; n--) {
      const phrase = toks.slice(i, i + n).join(' ').toLowerCase();
      const code = NAME_TO_CODE.get(phrase);
      if (code && !(n === 1 && toks[i].length <= 2)) { out.push({ text: toks.slice(i, i + n).join(' '), code, via: 'name', span: n }); i += n; matched = true; }
    }
    if (matched) continue;
    const t = toks[i];
    if (/^[A-Z]{2}$/.test(t) && CODE_TO_NAME.has(t)) out.push({ text: t, code: t, via: 'code', span: 1 });
    else out.push({ text: t });
    i++;
  }
  return out;
}

/** Replace state tokens in an identifier or label with a marker. Lowercased, joined by "_". Used to compare copies. */
export function maskStates(s: string, marker = 'st'): string {
  return markStates(s).map((t) => (t.code ? marker : t.text.toLowerCase())).join('_');
}

/** Mask state tokens inside free text (formulas, Apex). Words are identifiers. */
export function maskText(text: string): string {
  return text.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (w) => (/[A-Z]{2}/.test(w) ? maskWord(w) : w));
}
function maskWord(w: string): string {
  const toks = markStates(w);
  if (!toks.some((t) => t.code)) return w;
  return toks.map((t) => (t.code ? '<ST>' : t.text)).join('_') + (/__c$/i.test(w) ? '__c' : '');
}

/** Resolve a literal such as "GA" or "Georgia" to a state code. */
export function resolveStateValue(v: string): string | null {
  const t = v.trim();
  if (CODE_TO_NAME.has(t)) return t;
  return NAME_TO_CODE.get(t.toLowerCase()) ?? null;
}

/** Is this field name a state-like field (State, BillingState, Service_State__c, Province, Jurisdiction)? */
export function isStateLikeField(field: string): boolean {
  const last = field.split('.').pop() ?? field;
  return tokenize(last).some((t) => ['state', 'province', 'jurisdiction', 'st'].includes(t.toLowerCase()));
}

/** Is this field name a country field (BillingCountry, Country__c)? "CA" or "IN" there is a country, not a state. */
export function isCountryLikeField(field: string): boolean {
  const last = field.split('.').pop() ?? field;
  return tokenize(last).some((t) => t.toLowerCase() === 'country');
}

export interface StateTest { field: string; value: string; code: string }

/**
 * Find comparisons of a state-like field to a state value inside formula or Apex text.
 * In code (Apex), a single "=" is an assignment, so it counts only when the left side is a state-like field
 * (as in a SOQL WHERE clause).
 */
export function findStateTests(text: string, opts: { code?: boolean } = {}): StateTest[] {
  const out: StateTest[] = [];
  const seen = new Set<string>();
  const add = (field: string, value: string, single = false) => {
    const code = resolveStateValue(value);
    if (!code) return;
    if (isCountryLikeField(field)) return;
    if (opts.code && single && !isStateLikeField(field)) return;
    if (!isStateLikeField(field) && AMBIGUOUS.has(code)) return;
    const k = `${field}|${code}`;
    if (!seen.has(k)) { seen.add(k); out.push({ field, value, code }); }
  };
  const id = '([A-Za-z_][A-Za-z0-9_.$]*)';
  const lit = `["']([^"'\\n]{2,40})["']`;
  for (const m of text.matchAll(new RegExp(`ISPICKVAL\\(\\s*${id}\\s*,\\s*${lit}\\s*\\)`, 'g'))) add(m[1], m[2]);
  for (const m of text.matchAll(new RegExp(`${id}\\s*(==|!=|<>|=)\\s*${lit}`, 'g'))) add(m[1], m[3], m[2] === '=');
  for (const m of text.matchAll(new RegExp(`${lit}\\s*(==|!=|<>|=)\\s*${id}`, 'g'))) add(m[3], m[1], m[2] === '=');
  return out;
}
