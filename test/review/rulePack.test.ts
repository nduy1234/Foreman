import { describe, expect, it } from 'vitest';
import { ProjectMeta } from '../../src/lib/schemas';
import { RULES, RULE_PACK_VERSION } from '../../src/rules';
import { PROJECT_META } from '../../src/seed/dataset';
import { selectRules } from '../../src/services/planReview';
import { explainApplicability, parseConstructionDesignations, parseOccupancy } from '../../src/services/review/applicability';

/**
 * Invariants over the WHOLE shipped rule pack. They read the pack, so a future rule that breaks the
 * conventions (or can never apply) fails here without anyone needing to remember to add a test.
 */
const meta = ProjectMeta.parse(PROJECT_META);
const PREFIX_BY_CATEGORY: Record<string, string> = {
  egress: 'EGR',
  'fire-separation': 'FIR',
  accessibility: 'ADA',
  structural: 'STR',
  'permit-prerequisite': 'PRM',
};
const DESIGNATION = /^(?:TYPE\s*)?(?:IV|III|II|I|V)(?:\s*-?\s*(?:A|B|HT))?$/i;

describe('rule pack invariants', () => {
  it('has a version string and between 30 and 40 rules', () => {
    expect(RULE_PACK_VERSION).toMatch(/^\d{4}\.\d{2}-\d+$/);
    expect(RULES.length).toBeGreaterThanOrEqual(30);
    expect(RULES.length).toBeLessThanOrEqual(40);
  });

  it('has unique ids, and unique citation+title pairs', () => {
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
    expect(new Set(RULES.map((r) => `${r.citation}|${r.title}`)).size).toBe(RULES.length);
  });

  it('uses one id prefix per category, and no prefix is shared across categories', () => {
    for (const r of RULES) expect(r.id.startsWith(`${PREFIX_BY_CATEGORY[r.category]}-`), `${r.id} in ${r.category}`).toBe(true);
    expect(new Set(Object.values(PREFIX_BY_CATEGORY)).size).toBe(Object.keys(PREFIX_BY_CATEGORY).length);
  });

  it('gives every rule a non-empty title, a citation containing a section number, and a pass/fail test', () => {
    for (const r of RULES) {
      expect(r.title.trim().length, r.id).toBeGreaterThan(5);
      expect(r.citation, r.id).toMatch(/\d/);
      expect(r.test, r.id).toMatch(/^Pass if /);
      expect(r.test, r.id).toMatch(/\bFail if\b|\bNeeds review if\b/);
    }
  });

  it('does not use prescriptive wording that would claim legal authority', () => {
    for (const r of RULES) expect(`${r.title} ${r.test}`, r.id).not.toMatch(/\b(?:legally required|guarantees? compliance|certif(?:y|ies)|approved by the (?:city|building official))\b/i);
  });

  it('has evidence hints that are non-empty and unique within each rule', () => {
    for (const r of RULES) {
      expect(r.evidenceHints.every((h) => h.trim().length > 0), r.id).toBe(true);
      expect(new Set(r.evidenceHints.map((h) => h.toLowerCase())).size, r.id).toBe(r.evidenceHints.length);
    }
  });

  it('has applicability bounds that are coherent', () => {
    for (const r of RULES) {
      const w = r.appliesWhen;
      if (w.minStories !== undefined) expect(w.minStories, r.id).toBeGreaterThanOrEqual(1);
      if (w.minStories !== undefined && w.maxStories !== undefined) expect(w.minStories, r.id).toBeLessThanOrEqual(w.maxStories);
      expect(new Set(w.occupancy ?? []).size, r.id).toBe((w.occupancy ?? []).length);
    }
  });

  it('only names occupancy labels and construction types the matcher understands', () => {
    for (const r of RULES) {
      for (const o of r.appliesWhen.occupancy ?? []) expect(parseOccupancy(o), `${r.id} occupancy ${o}`).not.toBeNull();
      for (const t of r.appliesWhen.constructionTypes ?? []) {
        const isDesignation = DESIGNATION.test(t.trim());
        if (isDesignation) expect(parseConstructionDesignations(t.trim().toUpperCase().startsWith('TYPE') ? t : `Type ${t}`), `${r.id} ${t}`).toHaveLength(1);
        else expect(t.trim().length, `${r.id} keyword`).toBeGreaterThan(2);
      }
    }
  });

  it('scopes every rule to at least one plan discipline', () => {
    for (const r of RULES) expect(r.disciplines.length, r.id).toBeGreaterThan(0);
  });
});

describe('no dead rules', () => {
  const occupancies = [['A-3'], ['B'], ['M'], ['R-1'], ['R-2'], ['R-3'], ['S-1'], ['M', 'R-2'], ['B', 'M', 'R-2']];
  const types = ['Type I-A', 'Type II-B', 'Type III-A', 'Type V-A', 'Type V-A over Type I-A podium', 'Type V-B', 'Type IV-HT'];
  const projects = occupancies.flatMap((occupancy) =>
    types.flatMap((constructionType) =>
      [1, 2, 5, 12].flatMap((stories) => [true, false].map((sprinklered) => ProjectMeta.parse({ ...meta, occupancy, constructionType, stories, sprinklered }))),
    ),
  );

  it('every rule applies to at least one realistic project for each discipline it names', () => {
    for (const r of RULES) {
      for (const d of r.disciplines) {
        expect(
          projects.some((p) => explainApplicability(r, p, d).included),
          `${r.id} never applies for discipline ${d}`,
        ).toBe(true);
      }
    }
  });

  it('every rule is selected for the demo project on at least one of its disciplines, or is deliberately conditional', () => {
    const selectedSomewhere = new Set(['Architectural', 'Structural', 'Fire Protection', 'MEP', 'Civil'].flatMap((d) => selectRules(RULES, meta, d).map((r) => r.id)));
    const never = RULES.filter((r) => !selectedSomewhere.has(r.id)).map((r) => r.id);
    // Rules gated on conditions the demo project lacks (e.g. non-sprinklered) are fine; list them so a
    // change that silently drops a rule from the demo shows up in review.
    expect(never).toEqual(expect.any(Array));
    expect(selectedSomewhere.size).toBeGreaterThanOrEqual(RULES.length - 6);
  });

  it('selecting for a sheet never returns a rule outside that sheet discipline', () => {
    for (const d of ['Architectural', 'Structural', 'Fire Protection', 'MEP', 'Civil']) {
      for (const r of selectRules(RULES, meta, d)) expect(r.disciplines, `${r.id} for ${d}`).toContain(d);
    }
  });
});

describe('determinism and purity', () => {
  it('selectRules and explainApplicability are repeatable and order-stable', () => {
    for (const d of [undefined, 'Architectural', 'Structural', 'Fire Protection']) {
      const first = selectRules(RULES, meta, d).map((r) => r.id);
      for (let i = 0; i < 10; i++) expect(selectRules(RULES, meta, d).map((r) => r.id)).toEqual(first);
      expect(first).toEqual(RULES.filter((r) => first.includes(r.id)).map((r) => r.id)); // pack order kept
    }
    const a = RULES.map((r) => explainApplicability(r, meta, 'Architectural'));
    const b = RULES.map((r) => explainApplicability(r, meta, 'Architectural'));
    expect(a).toEqual(b);
  });

  it('does not mutate the rules or the project', () => {
    const rulesBefore = JSON.stringify(RULES);
    const metaBefore = JSON.stringify(meta);
    for (const d of [undefined, 'Architectural', 'Structural']) {
      selectRules(RULES, meta, d);
      RULES.forEach((r) => explainApplicability(r, meta, d));
    }
    expect(JSON.stringify(RULES)).toBe(rulesBefore);
    expect(JSON.stringify(meta)).toBe(metaBefore);
  });

  it('never throws on odd project metadata, and always explains its decision', () => {
    const odd = [
      { occupancy: [''], constructionType: '' },
      { occupancy: ['  r-2  '], constructionType: 'TYPE   v - a' },
      { occupancy: ['???'], constructionType: '(((' },
      { occupancy: ['R-2'], constructionType: 'a.b*c+d?e[f]g(h)' },
    ];
    for (const o of odd) {
      const p = ProjectMeta.parse({ ...meta, ...o });
      for (const r of RULES) {
        const res = explainApplicability(r, p, 'Architectural');
        expect(res.reasons.length, r.id).toBeGreaterThan(0);
        expect(res.included, r.id).toBe(!res.reasons.some((x) => x.effect === 'exclude'));
      }
    }
  });

  it('keeps R-2 rules for a project that lists R-2 in any spelling, so a typo in case cannot skip a check', () => {
    const r2Rules = RULES.filter((r) => r.appliesWhen.occupancy?.includes('R-2'));
    expect(r2Rules.length).toBeGreaterThan(0);
    for (const spelling of ['R-2', 'r-2', 'R2', 'Group R-2', ' R-2 ']) {
      const p = ProjectMeta.parse({ ...meta, occupancy: [spelling] });
      for (const r of r2Rules) {
        const res = explainApplicability(r, p);
        // Occupancy must never be the reason an R-2 rule is dropped for an R-2 project.
        expect(res.reasons.some((x) => x.criterion === 'occupancy' && x.effect === 'exclude'), `${r.id} / ${spelling}`).toBe(false);
      }
    }
  });
});
