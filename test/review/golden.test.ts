import { describe, expect, it } from 'vitest';
import type { LlmProvider } from '../../src/lib/llm';
import { ProjectMeta, type LlmFinding } from '../../src/lib/schemas';
import { RULES } from '../../src/rules';
import { PROJECT_META } from '../../src/seed/dataset';
import { evaluateSheet, validateFindings } from '../../src/services/planReview';

/**
 * Golden cases for the evidence gate. Each case is a model answer (as the LLM would return it) judged
 * against a small, controlled sheet, so every outcome is explainable from the inputs alone.
 */
const SHEET = [
  'GENERAL NOTES',
  'Corridor clear width: 40 in. minimum at all residential corridors.',
  'Door width: 36 in. clear (level 1)',
  'Door width: 36 in. clear (level 2)',
  'Stair 1 and Stair 2 entrances are 38 ft apart measured in a straight line.',
  'Overall diagonal of floor plate is 180 ft.',
  'Corridor walls: 1-hour fire-resistance-rated, UL U419',
  'Max travel distance to an exit: 190 ft (sprinklered).',
].join('\n');

const rules = RULES.filter((r) => ['EGR-1020.3', 'EGR-1007.1.1', 'EGR-1017.2', 'FIR-1020.2', 'ADA-404.2.7'].includes(r.id));
const finding = (patch: Partial<LlmFinding> & Pick<LlmFinding, 'ruleId'>): LlmFinding => ({
  status: 'fail',
  evidenceQuote: '',
  confidence: 0.9,
  suggestedFix: 'Fix it.',
  reasoning: '',
  ...patch,
});
const run = (raw: LlmFinding[], opts = {}) => validateFindings(raw, rules, SHEET, { sheetId: 'A-201', ...opts });
const only = (raw: LlmFinding[]) => run(raw).findings[0];

describe('golden: supported findings', () => {
  it('keeps a fail whose quote is exact and whose numbers trace to the sheet and the rule', () => {
    const f = only([
      finding({
        ruleId: 'EGR-1020.3',
        evidenceQuote: 'Corridor clear width: 40 in. minimum at all residential corridors.',
        reasoning: '40 in. < 44 in. required for corridors serving 50 or more occupants.',
      }),
    ]);
    expect(f).toMatchObject({ status: 'fail', suggestedFix: 'Fix it.' });
    expect(f.evidence).toMatchObject({ sheetId: 'A-201', match: 'exact', occurrences: 1 });
    expect(SHEET.slice(f.evidence!.start, f.evidence!.end)).toBe('Corridor clear width: 40 in. minimum at all residential corridors');
    expect(f.warnings).toBeUndefined();
    expect(f.downgradedFrom).toBeUndefined();
  });

  it('keeps a pass backed by a normalized quote, and records that it was normalized', () => {
    const f = only([
      finding({
        ruleId: 'EGR-1017.2',
        status: 'pass',
        suggestedFix: '',
        evidenceQuote: 'MAX TRAVEL DISTANCE TO AN EXIT: 190 FT (SPRINKLERED)',
        reasoning: 'Sprinklered; 190 ft is stated.',
      }),
    ]);
    expect(f).toMatchObject({ status: 'pass' });
    expect(f.evidence?.match).toBe('normalized');
    expect(f.downgradedFrom).toBeUndefined();
  });

  it('accepts reasoning arithmetic that derives from supported numbers', () => {
    const f = only([
      finding({
        ruleId: 'EGR-1007.1.1',
        evidenceQuote: 'Stair 1 and Stair 2 entrances are 38 ft apart measured in a straight line.',
        reasoning: 'Required 180 ft / 3 = 60 ft; 38 ft < 60 ft.',
      }),
    ]);
    expect(f.status).toBe('fail');
    expect(f.warnings).toBeUndefined();
  });

  it('keeps needs_review as needs_review', () => {
    const f = only([finding({ ruleId: 'FIR-1020.2', status: 'needs_review', evidenceQuote: 'Corridor walls: 1-hour fire-resistance-rated, UL U419', reasoning: 'Rating stated; assembly not shown.' })]);
    expect(f.status).toBe('needs_review');
  });
});

describe('golden: unsupported findings are rejected, never invented', () => {
  it('rejects a fabricated quote and says why', () => {
    const { findings, rejected } = run([finding({ ruleId: 'EGR-1020.3', evidenceQuote: 'Corridors are 44 in. wide throughout the building' })]);
    expect(findings).toEqual([]);
    expect(rejected).toContainEqual(expect.objectContaining({ ruleId: 'EGR-1020.3', reason: 'quote_not_in_source', detail: 'not_found' }));
  });

  it('rejects a quote with one figure changed (40 -> 44)', () => {
    const { findings, rejected } = run([finding({ ruleId: 'EGR-1020.3', evidenceQuote: 'Corridor clear width: 44 in. minimum at all residential corridors.' })]);
    expect(findings).toEqual([]);
    expect(rejected[0]).toMatchObject({ reason: 'quote_not_in_source' });
  });

  it('rejects a quote cut out of the middle of a number', () => {
    const { findings, rejected } = run([finding({ ruleId: 'EGR-1007.1.1', evidenceQuote: '8 ft apart measured in a straight line' })]);
    expect(findings).toEqual([]);
    expect(rejected[0]).toMatchObject({ reason: 'quote_not_in_source', detail: 'partial_token' });
  });

  it('rejects an empty quote and a too-short quote, for fails and passes alike', () => {
    for (const status of ['fail', 'pass', 'needs_review'] as const) {
      const empty = run([finding({ ruleId: 'EGR-1020.3', status, evidenceQuote: '' })]);
      expect(empty.findings, status).toEqual([]);
      expect(empty.rejected.find((r) => r.ruleId === 'EGR-1020.3'), status).toMatchObject({ reason: 'no_evidence' });
      const short = run([finding({ ruleId: 'EGR-1020.3', status, evidenceQuote: '40 in.' })]);
      expect(short.findings, status).toEqual([]);
      expect(short.rejected.find((r) => r.ruleId === 'EGR-1020.3'), status).toMatchObject({ detail: 'too_short' });
    }
  });

  it('records rules the model never answered as missing, and not_applicable as not a finding', () => {
    const { findings, rejected } = run([finding({ ruleId: 'ADA-404.2.7', status: 'not_applicable' })]);
    expect(findings).toEqual([]);
    expect(rejected).toContainEqual(expect.objectContaining({ ruleId: 'ADA-404.2.7', reason: 'not_applicable' }));
    for (const id of ['EGR-1020.3', 'EGR-1007.1.1', 'EGR-1017.2', 'FIR-1020.2']) {
      expect(rejected).toContainEqual(expect.objectContaining({ ruleId: id, reason: 'missing' }));
    }
  });

  it('rejects unknown rule ids and counts only the first answer per rule', () => {
    const q = 'Corridor clear width: 40 in. minimum at all residential corridors.';
    const { findings, rejected } = run([
      finding({ ruleId: 'NOPE-1', evidenceQuote: q }),
      finding({ ruleId: 'EGR-1020.3', evidenceQuote: q, status: 'fail' }),
      finding({ ruleId: 'EGR-1020.3', evidenceQuote: q, status: 'pass' }),
    ]);
    expect(rejected).toContainEqual(expect.objectContaining({ ruleId: 'NOPE-1', reason: 'unknown_rule' }));
    expect(findings.filter((f) => f.ruleId === 'EGR-1020.3')).toHaveLength(1);
    expect(findings[0].status).toBe('fail');
  });
});

describe('golden: ambiguous and weakly supported findings are handled conservatively', () => {
  const dup = 'Door width: 36 in. clear';

  it('downgrades a PASS whose quote appears in several places to needs_review', () => {
    const f = only([finding({ ruleId: 'ADA-404.2.7', status: 'pass', suggestedFix: '', evidenceQuote: dup, reasoning: 'Door is 36 in. clear.' })]);
    expect(f.status).toBe('needs_review');
    expect(f.downgradedFrom).toBe('pass');
    expect(f.warnings).toContain('ambiguous_quote');
    expect(f.evidence).toMatchObject({ match: 'ambiguous', occurrences: 2 });
    expect(f.reasoning).toMatch(/Downgraded from pass/);
    expect(f.suggestedFix).toBe(''); // no fix was proposed for a pass
  });

  it('keeps an ambiguous FAIL as a fail (a human reviews fails anyway) but flags it', () => {
    const f = only([finding({ ruleId: 'ADA-404.2.7', status: 'fail', evidenceQuote: dup, reasoning: 'Door is 36 in. clear.' })]);
    expect(f.status).toBe('fail');
    expect(f.warnings).toEqual(['ambiguous_quote']);
    expect(f.downgradedFrom).toBeUndefined();
  });

  it('shows a low-confidence FAIL as needs_review and keeps a confident one', () => {
    const quote = 'Corridor clear width: 40 in. minimum at all residential corridors.';
    const low = only([finding({ ruleId: 'EGR-1020.3', status: 'fail', confidence: 0.3, evidenceQuote: quote, reasoning: 'Maybe narrow.' })]);
    expect(low).toMatchObject({ status: 'needs_review', downgradedFrom: 'fail', warnings: ['low_confidence_fail'] });
    expect(low.reasoning).toMatch(/only 30% confident/);
    const high = only([finding({ ruleId: 'EGR-1020.3', status: 'fail', confidence: 0.6, evidenceQuote: quote, reasoning: '40 in. < 44 in.' })]);
    expect(high.status).toBe('fail');
  });

  it('downgrades a PASS whose reasoning asserts a number found nowhere', () => {
    const f = only([
      finding({
        ruleId: 'EGR-1020.3',
        status: 'pass',
        suggestedFix: '',
        evidenceQuote: 'Corridor clear width: 40 in. minimum at all residential corridors.',
        reasoning: 'Corridors are 137 in. wide, exceeding the 44 in. required.',
      }),
    ]);
    expect(f.status).toBe('needs_review');
    expect(f.downgradedFrom).toBe('pass');
    expect(f.warnings).toEqual(['unsupported_numbers:137']);
    expect(f.reasoning).toContain('137');
  });

  it('flags but does not soften a FAIL with an unsupported number', () => {
    const f = only([
      finding({
        ruleId: 'EGR-1020.3',
        status: 'fail',
        evidenceQuote: 'Corridor clear width: 40 in. minimum at all residential corridors.',
        reasoning: 'Corridors are 137 in. wide, exceeding the 44 in. required.',
      }),
    ]);
    expect(f.status).toBe('fail');
    expect(f.warnings).toEqual(['unsupported_numbers:137']);
  });

  it('project facts can support a number the sheet does not state', () => {
    const base = finding({
      ruleId: 'EGR-1017.2',
      status: 'pass',
      suggestedFix: '',
      evidenceQuote: 'Max travel distance to an exit: 190 ft (sprinklered).',
      reasoning: 'Building is 62,000 sq ft; 190 ft is stated.',
    });
    expect(run([base]).findings[0].status).toBe('needs_review');
    expect(run([base], { projectFacts: '5 stories; 62000 sq ft' }).findings[0].status).toBe('pass');
  });

  it('a located quote is a pointer, not a verdict: confidence and status come from the model, untouched', () => {
    const f = only([finding({ ruleId: 'EGR-1020.3', status: 'pass', suggestedFix: '', confidence: 0.123, evidenceQuote: 'Corridor clear width: 40 in. minimum at all residential corridors.', reasoning: 'Looks fine.' })]);
    expect(f.status).toBe('pass'); // validator does not re-judge compliance
    expect(f.confidence).toBe(0.12);
  });
});

describe('golden: full pipeline attaches source references', () => {
  it('evaluateSheet findings carry sheet id and a character range into the sheet text', async () => {
    const provider: LlmProvider = {
      async chat(req) {
        const user = req.messages.find((m) => m.role === 'user')!.content;
        const ids = [...user.matchAll(/^- id: (\S+)$/gm)].map((m) => m[1]);
        const findings = ids.map((id) =>
          id === 'EGR-1020.3'
            ? { ruleId: id, status: 'fail', evidenceQuote: 'Corridor clear width: 40 in. minimum at all residential corridors.', confidence: 0.9, suggestedFix: 'Widen.', reasoning: '40 in. < 44 in.' }
            : { ruleId: id, status: 'not_applicable', evidenceQuote: '', confidence: 0.9, suggestedFix: '', reasoning: '' },
        );
        return { text: '', toolCalls: [{ id: 't', name: 'report_findings', arguments: { findings } }], finishReason: 'tool_use', usage: { input: 1, output: 1 } };
      },
    };
    const meta = ProjectMeta.parse(PROJECT_META);
    const sheet = { sheetId: 'A-201', title: 'Floor plan', discipline: 'Architectural', text: SHEET };
    const result = await evaluateSheet(sheet, meta, rules, { provider });
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].evidence).toMatchObject({ sheetId: 'A-201', match: 'exact', occurrences: 1 });
    const { start, end } = result.findings[0].evidence!;
    expect(SHEET.slice(start, end)).toContain('Corridor clear width: 40 in.');
  });
});

describe('golden: determinism', () => {
  it('produces identical output for identical input, and does not mutate its inputs', () => {
    const raw = [
      finding({ ruleId: 'EGR-1020.3', evidenceQuote: 'Corridor clear width: 40 in. minimum at all residential corridors.', reasoning: '40 in. < 44 in.' }),
      finding({ ruleId: 'ADA-404.2.7', status: 'pass', suggestedFix: '', evidenceQuote: 'Door width: 36 in. clear' }),
      finding({ ruleId: 'FIR-1020.2', evidenceQuote: 'made up text that is not on the sheet' }),
    ];
    const snapshot = JSON.stringify(raw);
    const first = run(raw);
    for (let i = 0; i < 10; i++) expect(run(raw)).toEqual(first);
    expect(JSON.stringify(raw)).toBe(snapshot);
  });
});
