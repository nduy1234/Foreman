import { describe, expect, it } from 'vitest';
import { ProjectMeta, Rule } from '../../src/lib/schemas';
import { RULES } from '../../src/rules';
import { PROJECT_META } from '../../src/seed/dataset';
import { ruleApplies, selectRules } from '../../src/services/planReview';
import { explainApplicability, parseConstructionDesignations, parseOccupancy } from '../../src/services/review/applicability';

const meta = ProjectMeta.parse(PROJECT_META);
const mkRule = (appliesWhen: Rule['appliesWhen'], disciplines: Rule['disciplines'] = []): Rule =>
  Rule.parse({ id: 'TST-1', category: 'egress', title: 't', citation: 'c', severity: 'low', disciplines, appliesWhen, test: 'Pass if the sheet shows it.' });
const withMeta = (patch: Partial<ProjectMeta>) => ProjectMeta.parse({ ...meta, ...patch });
const codes = (rule: Rule, m: ProjectMeta, d?: string) => explainApplicability(rule, m, d).reasons.map((r) => r.code);

describe('parseOccupancy', () => {
  it.each([
    ['R-2', { family: 'R', sub: '2' }],
    ['r-2', { family: 'R', sub: '2' }],
    ['R2', { family: 'R', sub: '2' }],
    ['R 2', { family: 'R', sub: '2' }],
    ['  Group R-2 ', { family: 'R', sub: '2' }],
    ['R', { family: 'R' }],
    ['M', { family: 'M' }],
    ['A-3', { family: 'A', sub: '3' }],
  ])('parses %s', (raw, expected) => {
    expect(parseOccupancy(raw)).toEqual(expected);
  });

  it.each(['', 'residential', 'R-22', 'RR', 'Z-1', 'B/M'])('does not guess for %j', (raw) => {
    expect(parseOccupancy(raw)).toBeNull();
  });
});

describe('occupancy applicability', () => {
  const r2 = mkRule({ occupancy: ['R-2'] });

  it('matches regardless of case, spacing and "Group" prefix', () => {
    for (const o of ['R-2', 'r-2', 'R2', 'Group R-2']) expect(ruleApplies(r2, withMeta({ occupancy: [o] }))).toBe(true);
  });

  it('matches one of several project occupancies', () => {
    expect(ruleApplies(r2, withMeta({ occupancy: ['M', 'R-2'] }))).toBe(true);
    expect(codes(r2, withMeta({ occupancy: ['M', 'R-2'] }))).toEqual(['occupancy_match']);
  });

  it('R versus R-2: a family-level rule covers every sub-group', () => {
    const family = mkRule({ occupancy: ['R'] });
    for (const o of ['R-1', 'R-2', 'R-3']) {
      expect(ruleApplies(family, withMeta({ occupancy: [o] }))).toBe(true);
      expect(codes(family, withMeta({ occupancy: [o] }))).toEqual(['occupancy_family_match']);
    }
    expect(ruleApplies(family, withMeta({ occupancy: ['B'] }))).toBe(false);
  });

  it('R versus R-2: a project that only says "R" keeps R-2 rules in, flagged uncertain', () => {
    const res = explainApplicability(r2, withMeta({ occupancy: ['R'] }));
    expect(res).toMatchObject({ included: true, uncertain: true });
    expect(res.reasons[0].code).toBe('occupancy_unspecified_include');
  });

  it('excludes a different sub-group or family', () => {
    expect(codes(r2, withMeta({ occupancy: ['R-1'] }))).toEqual(['occupancy_mismatch']);
    expect(ruleApplies(r2, withMeta({ occupancy: ['R-1'] }))).toBe(false);
    expect(ruleApplies(r2, withMeta({ occupancy: ['B', 'M'] }))).toBe(false);
  });

  it('does not confuse a family letter with a longer label ("RR", "R-22")', () => {
    expect(ruleApplies(r2, withMeta({ occupancy: ['R-22'] }))).toBe(false);
    expect(ruleApplies(mkRule({ occupancy: ['R'] }), withMeta({ occupancy: ['RR'] }))).toBe(false);
  });

  it('compares unparseable labels verbatim (case-insensitive) rather than guessing', () => {
    const custom = mkRule({ occupancy: ['Healthcare'] });
    expect(ruleApplies(custom, withMeta({ occupancy: ['healthcare'] }))).toBe(true);
    expect(ruleApplies(custom, withMeta({ occupancy: ['Hospital'] }))).toBe(false);
  });
});

describe('parseConstructionDesignations', () => {
  it.each([
    ['Type V-A over Type I-A podium', [{ numeral: 'V', sub: 'A' }, { numeral: 'I', sub: 'A' }]],
    ['V-A over I-A', [{ numeral: 'V', sub: 'A' }, { numeral: 'I', sub: 'A' }]],
    ['Type III-B', [{ numeral: 'III', sub: 'B' }]],
    ['Type IIIB', [{ numeral: 'III', sub: 'B' }]],
    ['type iv-ht', [{ numeral: 'IV', sub: 'HT' }]],
    ['Type V', [{ numeral: 'V' }]],
    ['Type II', [{ numeral: 'II' }]],
  ])('reads %s', (text, expected) => {
    expect(parseConstructionDesignations(text)).toEqual(expected);
  });

  it('ignores prose that merely contains roman-numeral letters', () => {
    for (const t of ['wood frame', 'I think it is typical', 'Level V', 'Vinyl siding', 'steel']) {
      expect(parseConstructionDesignations(t)).toEqual([]);
    }
  });
});

describe('construction-type applicability (no unsafe substring matching)', () => {
  const ct = (required: string[], project: string) => explainApplicability(mkRule({ constructionTypes: required }), withMeta({ constructionType: project }));

  it('I-A does not match III-A or II-A (old substring bug)', () => {
    expect(ct(['I-A'], 'Type III-A').included).toBe(false);
    expect(ct(['I-A'], 'Type II-A').included).toBe(false);
    expect(ct(['I-A'], 'Type III-A').reasons[0].code).toBe('construction_mismatch');
    expect(ct(['I-A'], 'Type I-A').included).toBe(true);
  });

  it('a bare numeral rule covers every sub-type but not other numerals', () => {
    expect(ct(['V'], 'Type V-A').included).toBe(true);
    expect(ct(['V'], 'Type V-B').included).toBe(true);
    expect(ct(['V'], 'Type IV-HT').included).toBe(false);
  });

  it('a sub-typed rule stays in (uncertain) when the project only says the numeral', () => {
    const res = ct(['V-A'], 'Type V');
    expect(res).toMatchObject({ included: true, uncertain: true });
    expect(ct(['V-A'], 'Type V-B').included).toBe(false);
  });

  it('finds the designation among several in a mixed-construction description', () => {
    expect(ct(['I-A'], 'Type V-A over Type I-A podium').included).toBe(true);
    expect(ct(['III-A'], 'Type V-A over Type I-A podium').included).toBe(false);
  });

  it('keyword rules match whole words only', () => {
    expect(ct(['podium'], 'Type V-A over Type I-A podium').included).toBe(true);
    expect(ct(['podium'], 'Type V-A over Type I-A podium level').included).toBe(true);
    expect(ct(['podium'], 'Type V-A, podiums everywhere').included).toBe(false);
    expect(ct(['pod'], 'Type V-A podium').included).toBe(false);
  });

  it('keyword rules respect explicit negation', () => {
    for (const t of ['Type V-A, no podium', 'Non-podium Type V-A', 'Type V-A without podium', 'Type V-A, not a podium']) {
      const res = ct(['podium'], t);
      expect(res.included, t).toBe(false);
      expect(res.reasons[0].code, t).toBe('construction_negated');
    }
  });

  it('a negated mention does not hide a later positive one', () => {
    expect(ct(['podium'], 'No podium at the east wing; podium at the west wing').included).toBe(true);
  });

  it('missing or non-designating construction text keeps designation rules in, flagged uncertain', () => {
    expect(ct(['I-A'], '')).toMatchObject({ included: true, uncertain: true });
    expect(ct(['I-A'], 'wood frame')).toMatchObject({ included: true, uncertain: true });
    expect(ct(['podium'], '')).toMatchObject({ included: true, uncertain: true });
  });

  it('a stated type with no podium mention excludes a podium rule (existing behaviour)', () => {
    expect(ct(['podium'], 'Type V-B').included).toBe(false);
    expect(ct(['podium'], 'Type V-B').reasons[0].code).toBe('construction_mismatch');
  });
});

describe('other criteria and reason codes', () => {
  it('reports stories and sprinkler reasons', () => {
    const rule = mkRule({ minStories: 3, maxStories: 6, sprinklered: true });
    expect(codes(rule, withMeta({ stories: 5, sprinklered: true }))).toEqual(['stories_ok', 'stories_ok', 'sprinklered_ok']);
    expect(codes(rule, withMeta({ stories: 2, sprinklered: true }))).toContain('stories_below_min');
    expect(codes(rule, withMeta({ stories: 7, sprinklered: true }))).toContain('stories_above_max');
    expect(codes(rule, withMeta({ stories: 5, sprinklered: false }))).toContain('sprinklered_mismatch');
  });

  it('applies story bounds inclusively', () => {
    const rule = mkRule({ minStories: 2, maxStories: 4 });
    for (const s of [2, 3, 4]) expect(ruleApplies(rule, withMeta({ stories: s }))).toBe(true);
    for (const s of [1, 5]) expect(ruleApplies(rule, withMeta({ stories: s }))).toBe(false);
  });

  it('reports discipline reasons, and no filtering without a discipline', () => {
    const rule = mkRule({}, ['Architectural']);
    expect(codes(rule, meta, 'Architectural')).toEqual(['discipline_match']);
    expect(codes(rule, meta, 'Structural')).toEqual(['discipline_mismatch']);
    expect(ruleApplies(rule, meta, 'Structural')).toBe(false);
    expect(codes(rule, meta)).toEqual(['discipline_not_filtered']);
    expect(ruleApplies(rule, meta, null)).toBe(true);
  });

  it('says so when a rule has no conditions', () => {
    expect(codes(mkRule({}), meta)).toEqual(['no_conditions']);
  });

  it('keeps every exclusion reason, not just the first', () => {
    const res = explainApplicability(mkRule({ occupancy: ['B'], minStories: 9 }), meta);
    expect(res.included).toBe(false);
    expect(res.reasons.filter((r) => r.effect === 'exclude').map((r) => r.code)).toEqual(['occupancy_mismatch', 'stories_below_min']);
  });

  it('an exclusion outranks an uncertain inclusion and is never "uncertain"', () => {
    const res = explainApplicability(mkRule({ occupancy: ['R-2'], minStories: 9 }), withMeta({ occupancy: ['R'] }));
    expect(res).toMatchObject({ included: false, uncertain: false });
  });
});

describe('backward compatibility with the existing API', () => {
  it('ruleApplies equals explainApplicability().included for every rule in the pack', () => {
    for (const d of [undefined, null, 'Architectural', 'Structural', 'Fire Protection', 'MEP']) {
      for (const r of RULES) expect(ruleApplies(r, meta, d)).toBe(explainApplicability(r, meta, d).included);
    }
  });

  it('selectRules still preserves pack order and equals filtering by ruleApplies', () => {
    const picked = selectRules(RULES, meta, 'Architectural').map((r) => r.id);
    expect(picked).toEqual(RULES.filter((r) => ruleApplies(r, meta, 'Architectural')).map((r) => r.id));
  });

  it('selects exactly what the original implementation selected, for well-formed projects and the shipped pack', () => {
    // Verbatim copy of the pre-hardening ruleApplies, kept as a reference oracle.
    const legacy = (rule: Rule, m: ProjectMeta, discipline?: string | null): boolean => {
      const w = rule.appliesWhen;
      if (discipline && rule.disciplines.length && !rule.disciplines.includes(discipline as never)) return false;
      if (w.occupancy?.length && !w.occupancy.some((o) => m.occupancy.includes(o))) return false;
      if (w.minStories !== undefined && m.stories < w.minStories) return false;
      if (w.maxStories !== undefined && m.stories > w.maxStories) return false;
      if (w.sprinklered !== undefined && m.sprinklered !== w.sprinklered) return false;
      if (w.constructionTypes?.length) {
        const c = m.constructionType.toLowerCase();
        if (!w.constructionTypes.some((t) => c.includes(t.toLowerCase()))) return false;
      }
      return true;
    };
    const projects = [
      meta,
      withMeta({ occupancy: ['B'], stories: 1, constructionType: 'Type V-B' }),
      withMeta({ occupancy: ['R-2'], stories: 4, constructionType: 'Type III-A' }),
      withMeta({ occupancy: ['M', 'R-2', 'B'], stories: 12, constructionType: 'Type I-A', sprinklered: false }),
      withMeta({ occupancy: ['A-3'], stories: 2, constructionType: 'Type II-B podium' }),
    ];
    for (const p of projects) {
      for (const d of [undefined, 'Architectural', 'Structural', 'Fire Protection', 'MEP', 'Civil']) {
        const before = RULES.filter((r) => legacy(r, p, d)).map((r) => r.id);
        const after = selectRules(RULES, p, d).map((r) => r.id);
        expect(after, `${p.occupancy.join('+')} / ${p.constructionType} / ${d}`).toEqual(before);
      }
    }
  });
});
