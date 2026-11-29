import { describe, expect, it } from 'vitest';
import { PLAN_SHEETS } from '../../src/seed/dataset';
import { normalizeForMatch, quoteFoundIn } from '../../src/services/planReview';
import {
  createEvidenceVerifier,
  extractNumberWords,
  extractNumbers,
  extractNumericClaims,
  findUnsupportedNumbers,
  normalizeWithMap,
  verifyQuote,
} from '../../src/services/review/evidence';

// Special characters are built from code points so this file stays pure ASCII.
const U = (...codes: number[]) => String.fromCharCode(...codes);
const FI_LIGATURE = U(0xfb01);
const SOFT_HYPHEN = U(0xad);
const NBSP = U(0xa0);
const EN_DASH = U(0x2013);
const LDQ = U(0x201c);
const RDQ = U(0x201d);
const RSQ = U(0x2019);
const ELLIPSIS = U(0x2026);

const A201 = PLAN_SHEETS.find((s) => s.sheetId === 'A-201')!;

describe('verifyQuote: match kinds', () => {
  const src = 'Corridor clear width: 40 in. minimum at all residential corridors.\nDoor hardware: lever handles.';

  it('exact: character-for-character, one place', () => {
    const m = verifyQuote('Corridor clear width: 40 in. minimum at all residential corridors.', src);
    expect(m).toMatchObject({ kind: 'exact', occurrences: 1 });
    // The range covers the words; trailing sentence punctuation the verifier strips is not included.
    expect(src.slice(m.start, m.end)).toBe('Corridor clear width: 40 in. minimum at all residential corridors');
  });

  it('normalized: differs only by case, whitespace, quotes or trailing punctuation', () => {
    expect(verifyQuote('  corridor CLEAR width:   40 in. minimum ', src)).toMatchObject({ kind: 'normalized', occurrences: 1 });
    expect(verifyQuote(`${LDQ}Corridor clear width: 40 in. minimum${RDQ}.`, src).kind).toBe('normalized');
    expect(verifyQuote(`${LDQ}Corridor clear width: 40 in. minimum${RDQ}`, src).kind).toBe('normalized');
  });

  it('unwraps a quotation only when it is wrapped on both sides (an inch mark is not a closing quote)', () => {
    expect(verifyQuote('door clear width: 36" minimum', 'door clear width: 36 in. minimum').kind).toBe('missing');
    expect(verifyQuote('door clear width: 36" minimum', 'door clear width: 36" minimum').kind).toBe('exact');
    expect(verifyQuote('clear width 36 in."', 'clear width 36 in. minimum').kind).toBe('missing');
  });

  it('ambiguous: the same words occur in more than one place', () => {
    const dup = 'Door width: 36 in. clear (level 1)\nDoor width: 36 in. clear (level 2)';
    const m = verifyQuote('Door width: 36 in. clear', dup);
    expect(m).toMatchObject({ kind: 'ambiguous', occurrences: 2 });
    expect(dup.slice(m.start, m.end)).toBe('Door width: 36 in. clear'); // first occurrence
  });

  it('ambiguity is judged after normalization (case differences do not hide a duplicate)', () => {
    expect(verifyQuote('Door width: 36 in. clear', 'Door width: 36 in. clear.\nDOOR WIDTH: 36 IN. CLEAR.').kind).toBe('ambiguous');
  });

  it('missing: reports why', () => {
    expect(verifyQuote('Corridors are 40 inches wide at all levels', src)).toMatchObject({ kind: 'missing', reason: 'not_found', occurrences: 0 });
    expect(verifyQuote('', src)).toMatchObject({ kind: 'missing', reason: 'empty' });
    expect(verifyQuote('   ', src)).toMatchObject({ kind: 'missing', reason: 'empty' });
    expect(verifyQuote('40 in.', src)).toMatchObject({ kind: 'missing', reason: 'too_short' });
  });

  it('keeps quoteFoundIn as a boolean view of the same decision', () => {
    expect(quoteFoundIn('Corridor clear width: 40 in. minimum', src)).toBe(true);
    expect(quoteFoundIn('Corridor clear width: 48 in. minimum', src)).toBe(false);
  });
});

describe('verifyQuote: bugs reproduced before the fix', () => {
  it('does not accept a number embedded in a longer number ("40 in." inside "140 in.")', () => {
    const m = verifyQuote('40 in. minimum corridor', 'Corridor 140 in. minimum corridor width');
    expect(m.kind).toBe('missing');
    expect(m.reason).toBe('partial_token');
  });

  it('does not accept a quote that starts or ends in the middle of a word', () => {
    const src = 'Corridor clear width: 44 in. minimum.';
    expect(verifyQuote('orridor clear width: 44 in.', src)).toMatchObject({ kind: 'missing', reason: 'partial_token' });
    expect(verifyQuote('Corridor clear width: 44 in. minim', src)).toMatchObject({ kind: 'missing', reason: 'partial_token' });
  });

  it('does not accept a whole number matching the front or back of a decimal', () => {
    expect(verifyQuote('clear width of 40 in the corridor', 'clear width of 40.5 in the corridor').kind).toBe('missing');
    expect(verifyQuote('clear rise of 5 in. at each stair', 'clear rise of 0.5 in. at each stair').kind).toBe('missing');
    expect(verifyQuote('clear rise of 5 in. at each stair', 'clear rise of 5 in. at each stair').kind).toBe('exact');
  });

  it('does not accept a figure inside a thousands-separated number', () => {
    expect(verifyQuote('concrete strength 4 psi minimum', 'concrete strength 4,000 psi minimum').kind).toBe('missing');
  });

  it('matches a hard hyphen broken across a PDF line ("Non-\\ncombustible")', () => {
    const src = 'General notes.\nNon-\ncombustible construction required throughout.';
    const m = verifyQuote('Non-combustible construction required', src);
    expect(m.kind).toBe('normalized');
    expect(src.slice(m.start, m.end)).toBe('Non-\ncombustible construction required');
  });

  it('matches a typesetting hyphen broken across a PDF line ("resis-\\ntance")', () => {
    const src = 'Fire-resis-\ntance rating of 1 hour applies at corridors.';
    const m = verifyQuote('fire-resistance rating of 1 hour', src);
    expect(m.kind).toBe('normalized');
    expect(src.slice(m.start, m.end)).toBe('Fire-resis-\ntance rating of 1 hour');
  });

  it('matches when the QUOTE carries the line-break hyphenation instead of the source', () => {
    expect(verifyQuote('Fire-resis-\ntance rating of 1 hour', 'Fire-resistance rating of 1 hour applies.').kind).toBe('normalized');
  });

  it('only repairs hyphenation across a real line break, not a spaced dash', () => {
    // "Stair 1 - stair 2" must not become "Stair 1stair 2".
    expect(verifyQuote('Stair 1stair 2 enclosure', 'Stair 1 - stair 2 enclosure').kind).toBe('missing');
    // A hyphen followed by a capital (a new sentence or heading) is not joined either.
    expect(verifyQuote('Exit-Stair enclosure rated', 'Exit-\nStair enclosure rated').kind).toBe('normalized'); // keep-hyphen reading
    expect(verifyQuote('ExitStair enclosure rated', 'Exit-\nStair enclosure rated').kind).toBe('missing');
  });

  it('expands ligatures and ignores soft hyphens, zero-width and non-breaking spaces', () => {
    expect(verifyQuote('The fire rating of 2 hours', `The ${FI_LIGATURE}re rating of 2 hours applies`).kind).toBe('normalized');
    expect(verifyQuote('corridor clear width: 44 in. minimum', `corri${SOFT_HYPHEN}dor clear width: 44 in. minimum`).kind).toBe('normalized');
    expect(verifyQuote('width: 40 in. minimum corridor', `width:${NBSP}40${NBSP}in. minimum corridor`).kind).toBe('normalized');
    expect(verifyQuote('lever handles 34-48 in. above floor', `lever handles 34${EN_DASH}48 in. above floor`).kind).toBe('normalized');
  });
});

describe('verifyQuote: elision with "..."', () => {
  const src = 'Stair 1 and Stair 2 entrances are 38 ft apart measured in a straight line. Overall diagonal of floor plate is 180 ft.';

  it('accepts ordered segments, with ASCII dots or an ellipsis character', () => {
    expect(verifyQuote('Stair 1 and Stair 2 entrances are 38 ft apart ... diagonal of floor plate is 180 ft', src).kind).toBe('normalized');
    expect(verifyQuote(`Stair 1 and Stair 2 entrances are 38 ft apart ${ELLIPSIS} diagonal of floor plate is 180 ft`, src).kind).toBe('normalized');
  });

  it('never reports an elided quote as exact', () => {
    expect(verifyQuote('Stair 1 and Stair 2 entrances ... 180 ft.', src).kind).not.toBe('exact');
  });

  it('rejects out-of-order segments', () => {
    expect(verifyQuote('diagonal of floor plate is 180 ft ... Stair 1 and Stair 2 entrances', src)).toMatchObject({ kind: 'missing', reason: 'out_of_order' });
  });

  it('rejects a trivially short segment that would match anywhere', () => {
    expect(verifyQuote('Stair 1 and Stair 2 entrances ... ft', src)).toMatchObject({ kind: 'missing', reason: 'segment_too_short' });
  });

  it('rejects a segment that is absent', () => {
    expect(verifyQuote('Stair 1 and Stair 2 entrances ... diagonal of floor plate is 200 ft', src)).toMatchObject({ kind: 'missing', reason: 'not_found' });
  });
});

describe('verifyQuote: source references', () => {
  it('start/end always delimit the matched words in the ORIGINAL text', () => {
    const src = `Level 1 ${NBSP}notes\n${FI_LIGATURE}re wall:  1-hour  rating\nExit  width:\t44 in.`;
    const cases: [string, string][] = [
      [`${FI_LIGATURE}re wall: 1-hour rating`, `${FI_LIGATURE}re wall:  1-hour  rating`],
      ['fire wall: 1-hour rating', `${FI_LIGATURE}re wall:  1-hour  rating`],
      ['exit width: 44 in.', 'Exit  width:\t44 in'],
    ];
    for (const [q, expected] of cases) {
      const m = verifyQuote(q, src);
      expect(m.kind, q).toBe('normalized');
      expect(src.slice(m.start, m.end), q).toBe(expected);
    }
  });

  it('whole lines of the demo plan sheet are found and located exactly', () => {
    const lines = A201.text.split('\n').filter((l) => l.trim().length >= 20);
    expect(lines.length).toBeGreaterThan(5);
    let ambiguous = 0;
    for (const line of lines) {
      const m = verifyQuote(line, A201.text);
      expect(m.kind, line).not.toBe('missing');
      if (m.kind === 'ambiguous') {
        ambiguous++;
        continue;
      }
      expect(normalizeForMatch(A201.text.slice(m.start, m.end))).toBe(normalizeForMatch(line).replace(/[.;,:]+$/, ''));
    }
    expect(ambiguous).toBeLessThan(lines.length); // sanity: not everything is ambiguous
  });
});

describe('verifyQuote: adversarial digit flips on the demo sheet', () => {
  it('a quote with one digit changed never validates (unless those words really occur elsewhere)', () => {
    const corpus = normalizeWithMap(A201.text, 'keep').text;
    let tried = 0;
    for (const line of A201.text.split('\n')) {
      const at = line.search(/\d/);
      if (at < 0 || line.trim().length < 20) continue;
      const flipped = `${line.slice(0, at)}${(Number(line[at]) + 1) % 10}${line.slice(at + 1)}`;
      if (corpus.includes(normalizeForMatch(flipped).replace(/[.;,:]+$/, ''))) continue;
      tried++;
      expect(verifyQuote(flipped, A201.text).kind, flipped).toBe('missing');
    }
    expect(tried).toBeGreaterThan(5);
  });

  it('a quote with a unit swapped or a word dropped never validates', () => {
    const src = 'Corridor clear width: 44 in. minimum at all residential corridors.';
    expect(verifyQuote('Corridor clear width: 44 ft. minimum at all residential corridors.', src).kind).toBe('missing');
    expect(verifyQuote('Corridor clear width: 44 in. at all residential corridors.', src).kind).toBe('missing');
    expect(verifyQuote('Corridor clear width: 44 in. maximum at all residential corridors.', src).kind).toBe('missing');
  });

  it('a quote glued from two separate lines without an ellipsis does not validate', () => {
    const src = 'Exit width: 44 in.\n\nSomething unrelated here.\n\nStair rise: 7 in. maximum.';
    expect(verifyQuote('Exit width: 44 in. Stair rise: 7 in. maximum.', src).kind).toBe('missing');
  });
});

describe('determinism and isolation', () => {
  const quotes = [
    'Corridor clear width: 40 in. minimum at all residential corridors.',
    'corridor clear width: 40 in. minimum',
    'Door width: 36 in. clear',
    'nothing like this in the sheet at all',
    '40 in.',
    '',
  ];

  it('returns identical results for identical input, any number of times', () => {
    const first = quotes.map((q) => verifyQuote(q, A201.text));
    for (let i = 0; i < 20; i++) expect(quotes.map((q) => verifyQuote(q, A201.text))).toEqual(first);
  });

  it('a shared verifier gives the same answers as fresh calls, in any order', () => {
    const v = createEvidenceVerifier(A201.text);
    const forward = quotes.map((q) => v(q));
    const backward = [...quotes].reverse().map((q) => v(q)).reverse();
    expect(forward).toEqual(backward);
    expect(forward).toEqual(quotes.map((q) => verifyQuote(q, A201.text)));
  });

  it('verifiers for different sources do not leak into each other', () => {
    const a = createEvidenceVerifier('The exit door is 36 in. wide at level one.');
    const b = createEvidenceVerifier('The exit door is 32 in. wide at level one.');
    expect(a('The exit door is 36 in. wide').kind).toBe('exact');
    expect(b('The exit door is 36 in. wide').kind).toBe('missing');
    expect(a('The exit door is 36 in. wide').kind).toBe('exact');
  });
});

describe('normalizeForMatch (unchanged public helper)', () => {
  it('still folds case, smart quotes, dashes and whitespace', () => {
    expect(normalizeForMatch(`f${RSQ}c ${EN_DASH} 4,000`)).toBe("f'c - 4,000");
  });
});

describe('numeric claims', () => {
  it('extracts plain, decimal and thousands-separated numbers', () => {
    expect(extractNumbers('4,000 psi, 0.2 in. per occupant, 112 occupants, 1,234.5')).toEqual([4000, 0.2, 112, 1234.5]);
  });

  it('treats only measurements and results as claims, not section numbers', () => {
    expect(extractNumericClaims('40 in. < 44 in. required for 112 occupants')).toEqual(expect.arrayContaining([40, 44, 112]));
    expect(extractNumericClaims('checked EGR-1020.3 against IBC Section 1020.3')).toEqual([]);
    expect(extractNumericClaims('112 occupants x 0.2 = 22.4')).toEqual(expect.arrayContaining([112, 22.4]));
  });

  it('accepts numbers that appear in the quote, rule text or project facts', () => {
    expect(findUnsupportedNumbers('40 in. < 44 in. required', ['Corridor clear width: 40 in.', 'at least 44 in. clear'])).toEqual([]);
  });

  it('accepts a result derived from supported numbers', () => {
    expect(findUnsupportedNumbers('112 occupants x 0.2 in. = 22.4 in. required', ['occupant load 112', 'at least 0.2 in. per occupant'])).toEqual([]);
    expect(findUnsupportedNumbers('180 ft / 3 = 60 ft', ['diagonal 180 ft', 'one third, 3 parts'])).toEqual([]);
  });

  it('reads number words and fractions in the support text ("one-third", "two exits")', () => {
    expect(extractNumberWords('at least one-third of the diagonal')).toEqual([1 / 3]);
    expect(extractNumberWords('two exits and three stairs')).toEqual(expect.arrayContaining([2, 3]));
    expect(findUnsupportedNumbers('required 60 ft (one-third of 180 ft); 38 ft < 60 ft', ['separated by one-third of the diagonal', 'diagonal 180 ft apart 38 ft'])).toEqual([]);
  });

  it('gives the same answer on every call (no regex state leaks between calls)', () => {
    const args: [string, string[]] = ['required 60 ft (one-third of 180 ft)', ['one-third of the diagonal', 'diagonal 180 ft']];
    const first = findUnsupportedNumbers(...args);
    for (let i = 0; i < 25; i++) {
      expect(findUnsupportedNumbers(...args)).toEqual(first);
      expect(extractNumberWords('one-third and half')).toEqual([1 / 3, 0.5]);
    }
  });

  it('flags a number that appears nowhere and cannot be derived', () => {
    expect(findUnsupportedNumbers('corridor is 137 in. wide', ['Corridor clear width: 40 in.', 'at least 44 in. clear'])).toEqual([137]);
  });

  it('is silent when the reasoning makes no numeric claims', () => {
    expect(findUnsupportedNumbers('The sheet addresses the rule.', [''])).toEqual([]);
    expect(findUnsupportedNumbers('', ['44 in.'])).toEqual([]);
  });
});
