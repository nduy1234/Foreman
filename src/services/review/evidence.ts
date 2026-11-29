/**
 * Evidence-quote verification. Pure: no Forge imports.
 *
 * What a successful match proves: the quoted words occur in the supplied sheet text (and where).
 * What it does NOT prove: that the sheet complies with, or violates, any code provision. Callers must
 * never present a located quote as a compliance determination.
 */

export type EvidenceMatchKind = 'exact' | 'normalized' | 'ambiguous' | 'missing';

export type MissingReason = 'empty' | 'too_short' | 'segment_too_short' | 'not_found' | 'partial_token' | 'out_of_order';

export interface EvidenceMatch {
  /**
   * exact       the quote appears character-for-character, exactly once
   * normalized  it appears exactly once, but only after normalization (case, whitespace, quotes,
   *             dashes, ligatures, PDF line-break hyphenation, "..." elision)
   * ambiguous   it appears at more than one place, so it cannot identify a single location
   * missing     it does not appear (see `reason`)
   */
  kind: EvidenceMatchKind;
  /** Number of places the quote matches (0 when missing). */
  occurrences: number;
  /** Character range of the first match in the ORIGINAL source text (end exclusive). */
  start?: number;
  end?: number;
  reason?: MissingReason;
}

const MIN_QUOTE_CHARS = 8;
const MIN_SEGMENT_CHARS = 4;

// ---------- normalization with an offset map back to the original text ----------

interface Normalized {
  text: string;
  /** starts[i] / ends[i]: original-text range that produced normalized char i. */
  starts: number[];
  ends: number[];
}

type HyphenMode = 'drop' | 'keep';

// Code points are spelled as numbers so the source stays pure ASCII (no editor/encoding surprises).
const ch = (...codes: number[]) => String.fromCharCode(...codes);
const inSet = (codes: number[], ranges: [number, number][] = []) => (c: string) => {
  const n = c.charCodeAt(0);
  return codes.includes(n) || ranges.some(([a, b]) => n >= a && n <= b);
};
const LIGATURES: Record<string, string> = {
  [ch(0xfb00)]: 'ff',
  [ch(0xfb01)]: 'fi',
  [ch(0xfb02)]: 'fl',
  [ch(0xfb03)]: 'ffi',
  [ch(0xfb04)]: 'ffl',
  [ch(0xfb05)]: 'st',
  [ch(0xfb06)]: 'st',
};
const isInvisible = inSet([0xad, 0x2060, 0xfeff], [[0x200b, 0x200d]]); // soft hyphen, zero-width chars, BOM
const isSingleQuote = inSet([0x2018, 0x2019, 0x201b, 0x2032]);
const isDoubleQuote = inSet([0x201c, 0x201d, 0x2033]);
const isDash = inSet([0x2212], [[0x2010, 0x2015]]);
const isLineBreak = inSet([10, 13, 0x2028, 0x2029]);
const ELLIPSIS = ch(0x2026);

function foldChar(c: string): string {
  if (isSingleQuote(c)) return "'";
  if (isDoubleQuote(c)) return '"';
  if (isDash(c)) return '-';
  return c;
}

/**
 * Case-fold, unify quotes/dashes, expand ligatures, drop invisible characters, collapse whitespace and
 * repair line-break hyphenation ("Non-\ncombustible"). A hyphen at a line end is ambiguous: it is either a
 * hard hyphen of the word ("non-combustible") or a typesetting break ("resis-tance"). `hyphen` picks
 * the reading: 'keep' joins the lines and keeps the hyphen, 'drop' joins them and removes it.
 */
export function normalizeWithMap(s: string, hyphen: HyphenMode): Normalized {
  const out: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const push = (ch: string, a: number, b: number) => {
    out.push(ch);
    starts.push(a);
    ends.push(b);
  };

  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (isInvisible(c)) {
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      let j = i;
      let lineBreak = false;
      while (j < s.length && (/\s/.test(s[j]) || isInvisible(s[j]))) {
        if (isLineBreak(s[j])) lineBreak = true;
        j++;
      }
      if (out.length > 0) {
        const prev = out[out.length - 1];
        const prev2 = out[out.length - 2];
        const next = s[j];
        const hyphenBreak = lineBreak && prev === '-' && prev2 !== undefined && /\p{L}/u.test(prev2) && next !== undefined && /\p{L}/u.test(next);
        if (hyphenBreak) {
          // 'keep' joins any "x-\ny" break; 'drop' also removes the hyphen, but only before a lowercase
          // letter (a capital after a line-end hyphen is a compound or heading, not a split word).
          if (hyphen === 'drop' && /\p{Ll}/u.test(next)) {
            out.pop();
            starts.pop();
            ends.pop();
          }
        } else if (prev !== ' ') {
          push(' ', i, j);
        }
      }
      i = j;
      continue;
    }
    const lig = LIGATURES[c];
    if (lig) {
      for (const ch of lig) push(ch, i, i + 1);
    } else {
      for (const ch of foldChar(c).toLowerCase()) push(ch, i, i + 1);
    }
    i++;
  }
  if (out[out.length - 1] === ' ') {
    out.pop();
    starts.pop();
    ends.pop();
  }
  return { text: out.join(''), starts, ends };
}

// ---------- token-boundary aware search ----------

const isAlnum = (ch: string | undefined) => ch !== undefined && ch !== '' && /[\p{L}\p{N}]/u.test(ch);
const isDigit = (ch: string | undefined) => ch !== undefined && ch !== '' && /\d/.test(ch);

/**
 * A match must not start or end in the middle of a word or number: "40 in." must not match inside
 * "140 in.", "width 40" must not match "width 40.5", and "ridor" must not match "corridor".
 */
function boundaryOk(text: string, a: number, b: number): boolean {
  const first = text[a];
  const last = text[b - 1];
  const before = text[a - 1];
  const after = text[b];
  if (isAlnum(first) && isAlnum(before)) return false;
  if (isAlnum(last) && isAlnum(after)) return false;
  if (isDigit(first) && (before === '.' || before === ',') && isDigit(text[a - 2])) return false;
  if (isDigit(last) && (after === '.' || after === ',') && isDigit(text[b + 1])) return false;
  return true;
}

function boundedPositions(text: string, seg: string, from = 0): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(seg, from); at >= 0; at = text.indexOf(seg, at + 1)) {
    if (boundaryOk(text, at, at + seg.length)) found.push(at);
  }
  return found;
}

function firstBounded(text: string, seg: string, from: number): number {
  for (let at = text.indexOf(seg, from); at >= 0; at = text.indexOf(seg, at + 1)) {
    if (boundaryOk(text, at, at + seg.length)) return at;
  }
  return -1;
}

interface ChainResult {
  count: number;
  first: { a: number; b: number } | null;
}

/** Segments (split on "...") must all appear, in order. Counts the distinct places the chain can start. */
function matchChain(text: string, segs: string[]): ChainResult {
  let count = 0;
  let first: ChainResult['first'] = null;
  for (const p of boundedPositions(text, segs[0])) {
    let cursor = p + segs[0].length;
    let ok = true;
    for (let k = 1; k < segs.length; k++) {
      const at = firstBounded(text, segs[k], cursor);
      if (at < 0) {
        ok = false;
        break;
      }
      cursor = at + segs[k].length;
    }
    if (ok) {
      count++;
      first ??= { a: p, b: cursor };
    }
  }
  return { count, first };
}

function prepareSegments(quote: string, hyphen: HyphenMode): string[] {
  let q = normalizeWithMap(quote, hyphen).text;
  // Unwrap a quotation only when it is wrapped on both sides ("..." or "...".), so a trailing inch/foot
  // mark such as 36" is never mistaken for a closing quote and silently dropped.
  const wrapped = /^(["'])(.*)\1[.;,:]*$/s.exec(q);
  if (wrapped) q = wrapped[2];
  q = q.replace(/[.;,:]+$/, '').trim();
  return q
    .split(new RegExp(String.raw`\s*(?:\.\.\.|${ELLIPSIS})\s*`))
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

const MODES: HyphenMode[] = ['drop', 'keep'];

/**
 * Build a verifier bound to one source text. The two normalized readings of the source are computed
 * once and reused for every quote (no module-level state: nothing is cached across calls).
 */
export function createEvidenceVerifier(source: string): (quote: string) => EvidenceMatch {
  const views = new Map<HyphenMode, Normalized>();
  const view = (m: HyphenMode) => {
    let v = views.get(m);
    if (!v) {
      v = normalizeWithMap(source, m);
      views.set(m, v);
    }
    return v;
  };

  return (quote: string): EvidenceMatch => {
    const trimmed = (quote ?? '').trim();
    if (!trimmed) return { kind: 'missing', occurrences: 0, reason: 'empty' };

    const base = prepareSegments(trimmed, 'drop');
    if (base.length === 0) return { kind: 'missing', occurrences: 0, reason: 'empty' };
    if (base.join('').length < MIN_QUOTE_CHARS) return { kind: 'missing', occurrences: 0, reason: 'too_short' };
    if (base.length > 1 && base.some((s) => s.length < MIN_SEGMENT_CHARS)) return { kind: 'missing', occurrences: 0, reason: 'segment_too_short' };

    const segSets = new Map<string, string[]>();
    for (const qm of MODES) {
      const segs = prepareSegments(trimmed, qm);
      segSets.set(segs.join('\u0000'), segs);
    }

    let best: { count: number; a: number; b: number; src: Normalized } | null = null;
    for (const sm of MODES) {
      const src = view(sm);
      for (const segs of segSets.values()) {
        const r = matchChain(src.text, segs);
        if (r.count > (best?.count ?? 0) && r.first) best = { count: r.count, a: r.first.a, b: r.first.b, src };
      }
    }

    if (!best) {
      const src = view('drop');
      const present = base.map((s) => boundedPositions(src.text, s).length > 0);
      let reason: MissingReason;
      if (present.every(Boolean)) reason = 'out_of_order';
      else if (base.every((s) => src.text.includes(s))) reason = 'partial_token';
      else reason = 'not_found';
      return { kind: 'missing', occurrences: 0, reason };
    }

    const start = best.src.starts[best.a];
    const end = best.src.ends[best.b - 1];
    if (best.count > 1) return { kind: 'ambiguous', occurrences: best.count, start, end };

    const elided = trimmed.includes('...') || trimmed.includes(ELLIPSIS);
    const verbatim = !elided && boundedPositions(source, trimmed).length === 1;
    return { kind: verbatim ? 'exact' : 'normalized', occurrences: 1, start, end };
  };
}

export function verifyQuote(quote: string, source: string): EvidenceMatch {
  return createEvidenceVerifier(source)(quote);
}

// ---------- numeric claims ----------

const NUMBER_RE = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;
const UNIT = String.raw`(?:in\.?|inch(?:es)?|ft\.?|feet|foot|psi|%|hrs?|hours?|minutes?|min\b|sf\b|sq\.?\s*ft\.?|gpm|lbs?|occupants?|persons?|people|stor(?:y|ies)|exits?|degrees?|${ch(0xb0)}|"|')`;
const UNIT_CLAIM_RE = new RegExp(String.raw`(?<![\w.])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s*${UNIT}`, 'gi');
const OPERATOR_CLAIM_RE = new RegExp(String.raw`[=<>*/${ch(0x2264, 0x2265, 0xd7)}]\s*(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)`, 'g');

const toNumber = (s: string) => Number(s.replace(/,/g, ''));

/** Every number appearing in the text ("4,000" -> 4000). */
export function extractNumbers(text: string): number[] {
  return [...text.matchAll(NUMBER_RE)].map((m) => toNumber(m[0])).filter(Number.isFinite);
}

/** Numbers asserted as measurements or results: followed by a unit, or on the right of = < > x /. */
export function extractNumericClaims(text: string): number[] {
  const nums = new Set<number>();
  for (const re of [UNIT_CLAIM_RE, OPERATOR_CLAIM_RE]) {
    for (const m of text.matchAll(re)) {
      const n = toNumber(m[1]);
      if (Number.isFinite(n)) nums.add(n);
    }
  }
  return [...nums];
}

const FRACTION_WORDS: [RegExp, number][] = [
  // No "g" flag: these are shared module-level regexes used with .test(), and a global regex keeps
  // lastIndex between calls, which would make results depend on call history.
  [/\btwo[- ]thirds\b/i, 2 / 3],
  [/\bone[- ]third\b/i, 1 / 3],
  [/\bthree[- ]quarters\b/i, 0.75],
  [/\b(?:one[- ]quarter|one[- ]fourth|quarter)\b/i, 0.25],
  [/\b(?:one[- ]half|half)\b/i, 0.5],
];
const CARDINAL_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/** Numbers written as words in support text ("one-third", "two exits"), so they can support a digit claim. */
export function extractNumberWords(text: string): number[] {
  const found: number[] = [];
  let rest = text;
  for (const [re, value] of FRACTION_WORDS) {
    if (re.test(rest)) {
      found.push(value);
      rest = rest.replace(new RegExp(re.source, 'gi'), ' '); // so "one-third" does not also count as "one"
    }
  }
  CARDINAL_WORDS.forEach((w, n) => {
    if (new RegExp(`\\b${w}\\b`, 'i').test(rest)) found.push(n);
  });
  return found;
}

const sameNumber = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
const DERIVED_CAP = 200;

/**
 * Numeric claims in `claim` that are neither present in any support text nor derivable from two supported
 * numbers by +, -, x or / (within 0.5 %, for rounded results such as 1/3 = 0.33). Support texts are
 * ordered by trust (quote first); only the first DERIVED_CAP distinct numbers are used for derivations.
 * This is a consistency screen, not a proof: a claim that passes may still be wrong.
 */
export function findUnsupportedNumbers(claim: string, supportTexts: string[]): number[] {
  const claims = extractNumericClaims(claim);
  if (claims.length === 0) return [];
  const known: number[] = [];
  for (const n of supportTexts.flatMap((t) => [...extractNumbers(t), ...extractNumberWords(t)])) if (!known.some((k) => sameNumber(k, n))) known.push(n);

  const derivable = (n: number) => {
    const pool = known.slice(0, DERIVED_CAP);
    const close = (v: number) => Math.abs(n - v) <= Math.max(0.01, Math.abs(n) * 0.005);
    for (let i = 0; i < pool.length; i++) {
      for (let j = 0; j < pool.length; j++) {
        if (i === j) continue;
        const a = pool[i];
        const b = pool[j];
        if (close(a + b) || close(a - b) || close(a * b) || (b !== 0 && close(a / b))) return true;
      }
    }
    return false;
  };
  return claims.filter((n) => !known.some((k) => sameNumber(k, n)) && !derivable(n)).sort((a, b) => a - b);
}
