import type { ProjectMeta, Rule } from '../../lib/schemas';

/**
 * Deterministic, explainable rule applicability. Pure: no Forge imports, no clock, no randomness.
 *
 * Design stance: a rule wrongly EXCLUDED is an unchecked requirement, which is the unsafe direction.
 * So when project facts are too coarse to decide (occupancy "R" for an R-2 rule, a construction type
 * with no recognisable designation) the rule is INCLUDED and flagged `uncertain`; it is excluded
 * only on a positive mismatch.
 */

export type ApplicabilityCriterion = 'none' | 'discipline' | 'occupancy' | 'stories' | 'sprinklered' | 'constructionType';

export type ApplicabilityCode =
  | 'no_conditions'
  | 'discipline_match'
  | 'discipline_mismatch'
  | 'discipline_not_filtered'
  | 'occupancy_match'
  | 'occupancy_family_match'
  | 'occupancy_unspecified_include'
  | 'occupancy_mismatch'
  | 'stories_ok'
  | 'stories_below_min'
  | 'stories_above_max'
  | 'sprinklered_ok'
  | 'sprinklered_mismatch'
  | 'construction_match'
  | 'construction_unspecified_include'
  | 'construction_negated'
  | 'construction_mismatch';

export interface ApplicabilityReason {
  criterion: ApplicabilityCriterion;
  code: ApplicabilityCode;
  effect: 'include' | 'include_uncertain' | 'exclude';
  detail: string;
}

export interface ApplicabilityResult {
  ruleId: string;
  included: boolean;
  /** Included only because project facts were too coarse to rule it out. */
  uncertain: boolean;
  reasons: ApplicabilityReason[];
}

// ---------- occupancy ----------

export interface OccupancyGroup {
  /** Single IBC letter, e.g. "R". */
  family: string;
  /** Digit sub-group, e.g. "2" for R-2. Absent when only the family was given. */
  sub?: string;
}

const OCCUPANCY_RE = /^([ABEFHIMRSU])(?:\s*[-_.]?\s*(\d))?$/;

/**
 * Parse an occupancy label. Accepts "R-2", "r-2", "R2", "R 2", "Group R-2" and bare families ("R").
 * Returns null for anything else (callers then compare the cleaned string verbatim).
 */
export function parseOccupancy(raw: string): OccupancyGroup | null {
  const s = raw
    .trim()
    .toUpperCase()
    .replace(/^(?:OCCUPANCY\s+)?(?:GROUP|GRP)\s+/, '');
  const m = OCCUPANCY_RE.exec(s);
  if (!m) return null;
  return m[2] === undefined ? { family: m[1] } : { family: m[1], sub: m[2] };
}

const cleanOccupancy = (raw: string) => raw.trim().toUpperCase().replace(/\s+/g, ' ');

type OccLevel = 'exact' | 'family' | 'unspecified' | 'none';

function occupancyLevel(ruleOcc: string, projectOcc: string): OccLevel {
  const r = parseOccupancy(ruleOcc);
  const p = parseOccupancy(projectOcc);
  if (!r || !p) return cleanOccupancy(ruleOcc) === cleanOccupancy(projectOcc) ? 'exact' : 'none';
  if (r.family !== p.family) return 'none';
  if (r.sub === undefined) return p.sub === undefined ? 'exact' : 'family'; // rule names the whole family
  if (p.sub === undefined) return 'unspecified'; // project only says "R"; rule needs R-2
  return r.sub === p.sub ? 'exact' : 'none';
}

function occupancyReason(required: string[], project: string[]): ApplicabilityReason {
  const levels = required.flatMap((r) => project.map((p) => occupancyLevel(r, p)));
  const want = required.join(' | ');
  const have = project.join(', ') || '(none stated)';
  if (project.length === 0) {
    return { criterion: 'occupancy', code: 'occupancy_unspecified_include', effect: 'include_uncertain', detail: `Project states no occupancy; rule needs ${want}.` };
  }
  if (levels.includes('exact')) return { criterion: 'occupancy', code: 'occupancy_match', effect: 'include', detail: `Project occupancy ${have} matches ${want}.` };
  if (levels.includes('family')) return { criterion: 'occupancy', code: 'occupancy_family_match', effect: 'include', detail: `Project occupancy ${have} is within ${want}.` };
  if (levels.includes('unspecified')) {
    return { criterion: 'occupancy', code: 'occupancy_unspecified_include', effect: 'include_uncertain', detail: `Project occupancy ${have} names only the group; rule needs ${want}.` };
  }
  return { criterion: 'occupancy', code: 'occupancy_mismatch', effect: 'exclude', detail: `Project occupancy ${have} does not include ${want}.` };
}

// ---------- construction type ----------

export interface ConstructionDesignation {
  /** Roman numeral type: I, II, III, IV or V. */
  numeral: string;
  /** A, B or HT when given. */
  sub?: string;
}

const NUMERAL = 'IV|III|II|I|V';
const DESIGNATION_WITH_TYPE = new RegExp(`\\bTYPE\\s*(${NUMERAL})(?:\\s*-?\\s*(A|B|HT))?(?![A-Z0-9])`, 'g');
const DESIGNATION_BARE = new RegExp(`(?<![A-Z0-9])(${NUMERAL})\\s*-\\s*(A|B|HT)(?![A-Z0-9])`, 'g');
const RULE_DESIGNATION = new RegExp(`^(?:TYPE\\s*)?(${NUMERAL})(?:\\s*-?\\s*(A|B|HT))?$`);

/** Find IBC construction type designations such as "Type V-A" or "I-A" in free text. */
export function parseConstructionDesignations(text: string): ConstructionDesignation[] {
  const s = text.toUpperCase();
  const found: { at: number; end: number; d: ConstructionDesignation }[] = [];
  for (const re of [DESIGNATION_WITH_TYPE, DESIGNATION_BARE]) {
    re.lastIndex = 0;
    for (let m = re.exec(s); m; m = re.exec(s)) {
      const end = m.index + m[0].length;
      // "Type V-A" is matched by the prefixed pattern first; skip the bare pattern's hit inside it.
      if (found.some((f) => m!.index >= f.at && m!.index < f.end)) continue;
      found.push({ at: m.index, end, d: m[2] ? { numeral: m[1], sub: m[2] } : { numeral: m[1] } });
    }
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.d);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

type ConLevel = 'match' | 'unspecified' | 'negated' | 'none';

function designationLevel(ruleEntry: { numeral: string; sub?: string }, project: ConstructionDesignation[]): ConLevel {
  // No recognisable designation (empty, or text like "wood frame"): cannot rule the rule out.
  if (project.length === 0) return 'unspecified';
  let level: ConLevel = 'none';
  for (const p of project) {
    if (p.numeral !== ruleEntry.numeral) continue;
    if (!ruleEntry.sub || p.sub === ruleEntry.sub) return 'match';
    if (!p.sub) level = 'unspecified'; // project says "Type V", rule needs V-A
  }
  return level;
}

const NEGATION_BEFORE = /\b(?:no|not|non|without)[\s-]*(?:(?:an?|the|any)\s+)?$/i;

function keywordLevel(keyword: string, projectText: string): ConLevel {
  if (projectText.trim() === '') return 'unspecified';
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(keyword.trim())}(?![\\p{L}\\p{N}])`, 'giu');
  let negated = false;
  for (let m = re.exec(projectText); m; m = re.exec(projectText)) {
    if (NEGATION_BEFORE.test(projectText.slice(0, m.index))) negated = true;
    else return 'match';
  }
  return negated ? 'negated' : 'none';
}

function constructionReason(required: string[], projectText: string): ApplicabilityReason {
  const project = parseConstructionDesignations(projectText);
  const want = required.join(' | ');
  const levels = required.map((entry) => {
    const d = RULE_DESIGNATION.exec(entry.trim().toUpperCase());
    return d ? designationLevel({ numeral: d[1], sub: d[2] }, project) : keywordLevel(entry, projectText);
  });
  const shown = projectText.trim() || '(none stated)';
  if (levels.includes('match')) return { criterion: 'constructionType', code: 'construction_match', effect: 'include', detail: `Construction type "${shown}" matches ${want}.` };
  if (levels.includes('unspecified')) {
    return { criterion: 'constructionType', code: 'construction_unspecified_include', effect: 'include_uncertain', detail: `Construction type "${shown}" is too general to rule out ${want}.` };
  }
  if (levels.includes('negated')) return { criterion: 'constructionType', code: 'construction_negated', effect: 'exclude', detail: `Construction type "${shown}" explicitly excludes ${want}.` };
  return { criterion: 'constructionType', code: 'construction_mismatch', effect: 'exclude', detail: `Construction type "${shown}" does not match ${want}.` };
}

// ---------- main entry ----------

export function explainApplicability(rule: Rule, meta: ProjectMeta, discipline?: string | null): ApplicabilityResult {
  const reasons: ApplicabilityReason[] = [];
  const w = rule.appliesWhen;

  if (rule.disciplines.length) {
    if (!discipline) {
      reasons.push({ criterion: 'discipline', code: 'discipline_not_filtered', effect: 'include', detail: `No sheet discipline given; rule is scoped to ${rule.disciplines.join(', ')}.` });
    } else if (rule.disciplines.includes(discipline as never)) {
      reasons.push({ criterion: 'discipline', code: 'discipline_match', effect: 'include', detail: `Sheet discipline ${discipline} is in ${rule.disciplines.join(', ')}.` });
    } else {
      reasons.push({ criterion: 'discipline', code: 'discipline_mismatch', effect: 'exclude', detail: `Sheet discipline ${discipline} is not in ${rule.disciplines.join(', ')}.` });
    }
  }

  if (w.occupancy?.length) reasons.push(occupancyReason(w.occupancy, meta.occupancy));

  if (w.minStories !== undefined) {
    reasons.push(
      meta.stories < w.minStories
        ? { criterion: 'stories', code: 'stories_below_min', effect: 'exclude', detail: `${meta.stories} stories is below the minimum of ${w.minStories}.` }
        : { criterion: 'stories', code: 'stories_ok', effect: 'include', detail: `${meta.stories} stories meets the minimum of ${w.minStories}.` },
    );
  }
  if (w.maxStories !== undefined) {
    reasons.push(
      meta.stories > w.maxStories
        ? { criterion: 'stories', code: 'stories_above_max', effect: 'exclude', detail: `${meta.stories} stories is above the maximum of ${w.maxStories}.` }
        : { criterion: 'stories', code: 'stories_ok', effect: 'include', detail: `${meta.stories} stories is within the maximum of ${w.maxStories}.` },
    );
  }

  if (w.sprinklered !== undefined) {
    reasons.push(
      meta.sprinklered !== w.sprinklered
        ? { criterion: 'sprinklered', code: 'sprinklered_mismatch', effect: 'exclude', detail: `Rule needs sprinklered=${w.sprinklered}; project is sprinklered=${meta.sprinklered}.` }
        : { criterion: 'sprinklered', code: 'sprinklered_ok', effect: 'include', detail: `Project sprinklered=${meta.sprinklered} as the rule requires.` },
    );
  }

  if (w.constructionTypes?.length) reasons.push(constructionReason(w.constructionTypes, meta.constructionType));

  if (reasons.length === 0) {
    reasons.push({ criterion: 'none', code: 'no_conditions', effect: 'include', detail: 'Rule has no applicability conditions.' });
  }

  const included = !reasons.some((r) => r.effect === 'exclude');
  const uncertain = included && reasons.some((r) => r.effect === 'include_uncertain');
  return { ruleId: rule.id, included, uncertain, reasons };
}
