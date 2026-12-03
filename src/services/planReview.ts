import { z } from 'zod';
import { completeStructured, LlmProvider, MODELS } from '../lib/llm';
import { LlmFinding, ProjectMeta, Rule } from '../lib/schemas';
import { explainApplicability } from './review/applicability';
import { createEvidenceVerifier, findUnsupportedNumbers, verifyQuote } from './review/evidence';

/**
 * Plan-vs-code review engine (pure: no Forge storage or Jira calls here).
 *
 *   selectRules  -> which rules apply to this project + sheet discipline
 *   evaluate     -> LLM judges each rule against the sheet text (batched, structured output)
 *   validate     -> keep only findings whose evidence quote really appears in the sheet text
 */

export interface PlanSheetInput {
  sheetId: string;
  title: string;
  discipline?: string | null;
  text: string;
}

export interface ReviewFinding {
  ruleId: string;
  category: Rule['category'];
  title: string;
  citation: string;
  severity: Rule['severity'];
  status: 'pass' | 'fail' | 'needs_review';
  evidenceQuote: string;
  confidence: number;
  suggestedFix: string;
  reasoning: string;
  /**
   * Where the quote was located (additive; not persisted by `saveReview`). Locating a quote shows what the
   * sheet says; it is not a determination that the sheet complies with the rule.
   */
  evidence?: EvidenceReference;
  /** Machine-readable cautions, e.g. "ambiguous_quote", "unsupported_numbers:44,112". */
  warnings?: string[];
  /** Set when validation softened the model's status (only ever pass -> needs_review). */
  downgradedFrom?: 'pass' | 'fail';
}

export interface EvidenceReference {
  sheetId?: string;
  match: 'exact' | 'normalized' | 'ambiguous';
  occurrences: number;
  /** Character range in the original sheet text (end exclusive); the first match when ambiguous. */
  start: number;
  end: number;
}

export interface RejectedFinding {
  ruleId: string;
  status: string;
  reason: 'no_evidence' | 'quote_not_in_source' | 'not_applicable' | 'unknown_rule' | 'missing';
  quote?: string;
  /** For quote_not_in_source: why the quote could not be located (see MissingReason). */
  detail?: string;
}

export interface ReviewResult {
  sheetId: string;
  rulesChecked: number;
  findings: ReviewFinding[];
  rejected: RejectedFinding[];
  usage: { input: number; output: number };
  model: string;
}

// ---------- rule selection ----------

export { explainApplicability } from './review/applicability';
export type { ApplicabilityCode, ApplicabilityReason, ApplicabilityResult } from './review/applicability';

/** Boolean view of `explainApplicability` (same signature as before the hardening work). */
export function ruleApplies(rule: Rule, meta: ProjectMeta, discipline?: string | null): boolean {
  return explainApplicability(rule, meta, discipline).included;
}

export function selectRules(rules: Rule[], meta: ProjectMeta, discipline?: string | null): Rule[] {
  return rules.filter((r) => ruleApplies(r, meta, discipline));
}

// ---------- evidence validation ----------

/** Normalize for quote matching: case, whitespace, smart quotes, dashes, trailing punctuation. */
export function normalizeForMatch(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when the quote can be located in the source (see `verifyQuote` for the exact / normalized /
 * ambiguous / missing distinction). Quotes elided with "..." must have every segment present, in order.
 * A located quote is evidence of what the sheet says, never proof of code compliance.
 */
export function quoteFoundIn(quote: string, source: string): boolean {
  return verifyQuote(quote, source).kind !== 'missing';
}

export interface ValidateOptions {
  /** Recorded on each finding's `evidence` so a reviewer can jump to the source. */
  sheetId?: string;
  /** Extra text (project facts) whose numbers may support the reasoning's numeric claims. */
  projectFacts?: string;
}

/** Fails below this model confidence are shown as needs_review. */
export const LOW_CONFIDENCE_FAIL = 0.6;

export function validateFindings(
  raw: LlmFinding[],
  rules: Rule[],
  sourceText: string,
  opts: ValidateOptions = {},
): { findings: ReviewFinding[]; rejected: RejectedFinding[] } {
  const byId = new Map(rules.map((r) => [r.id, r]));
  const findings: ReviewFinding[] = [];
  const rejected: RejectedFinding[] = [];
  const seen = new Set<string>();
  const verify = createEvidenceVerifier(sourceText);

  for (const f of raw) {
    const rule = byId.get(f.ruleId);
    if (!rule) {
      rejected.push({ ruleId: f.ruleId, status: f.status, reason: 'unknown_rule' });
      continue;
    }
    if (seen.has(f.ruleId)) continue; // first answer per rule wins
    seen.add(f.ruleId);
    if (f.status === 'not_applicable') {
      rejected.push({ ruleId: f.ruleId, status: f.status, reason: 'not_applicable' });
      continue;
    }
    const quote = f.evidenceQuote?.trim() ?? '';
    if (!quote) {
      rejected.push({ ruleId: f.ruleId, status: f.status, reason: 'no_evidence' });
      continue;
    }
    const match = verify(quote);
    if (match.kind === 'missing') {
      rejected.push({ ruleId: f.ruleId, status: f.status, reason: 'quote_not_in_source', quote, detail: match.reason });
      continue;
    }

    // Conservative handling: a "pass" must rest on evidence that pins down one place and on numbers that
    // trace back to the sheet. Otherwise it becomes "needs_review" for a human. Fails are never softened.
    let status = f.status;
    let reasoning = f.reasoning;
    const warnings: string[] = [];
    const downgrade = (why: string) => {
      if (status !== 'pass') return;
      status = 'needs_review';
      reasoning = `${reasoning ? `${reasoning} ` : ''}[Downgraded from pass: ${why}]`;
    };
    if (match.kind === 'ambiguous') {
      warnings.push('ambiguous_quote');
      downgrade(`the quote matches ${match.occurrences} places in the sheet, so it does not identify the supporting text`);
    }
    const unsupported = findUnsupportedNumbers(f.reasoning ?? '', [quote, rule.id, rule.citation, rule.title, rule.test, opts.projectFacts ?? '', sourceText]);
    if (unsupported.length) {
      warnings.push(`unsupported_numbers:${unsupported.join(',')}`);
      downgrade(`the reasoning relies on ${unsupported.join(', ')}, which is not found in the sheet, rule or project facts`);
    }

    // A fail the model itself is unsure of is shown as needs_review, so a guess never reads as a violation.
    if (status === 'fail' && f.confidence < LOW_CONFIDENCE_FAIL) {
      status = 'needs_review';
      warnings.push('low_confidence_fail');
      reasoning = `${reasoning ? `${reasoning} ` : ''}[Shown as needs review: the model was only ${Math.round(f.confidence * 100)}% confident in a fail]`;
    }

    findings.push({
      ruleId: rule.id,
      category: rule.category,
      title: rule.title,
      citation: rule.citation,
      severity: rule.severity,
      status,
      evidenceQuote: quote,
      confidence: Math.round(f.confidence * 100) / 100,
      suggestedFix: status === 'pass' ? '' : f.suggestedFix,
      reasoning,
      evidence: { sheetId: opts.sheetId, match: match.kind, occurrences: match.occurrences, start: match.start ?? 0, end: match.end ?? 0 },
      ...(warnings.length ? { warnings } : {}),
      ...(status !== f.status ? { downgradedFrom: f.status as 'pass' | 'fail' } : {}),
    });
  }
  for (const r of rules) {
    if (!seen.has(r.id)) rejected.push({ ruleId: r.id, status: 'missing', reason: 'missing' });
  }
  return { findings, rejected };
}

// ---------- LLM evaluation ----------

export const BatchSchema = z.object({
  findings: z.array(LlmFinding).describe('Exactly one entry per rule, in the order given.'),
});

export const SYSTEM_PROMPT = `You are a senior building-code plan reviewer helping a construction project team.
You check one plan sheet against a list of code rules. Each rule has an id, a citation and a pass/fail test.

For EVERY rule return one entry:
- status "fail": the sheet text shows something that violates the test.
- status "pass": the sheet text shows something that satisfies the test.
- status "needs_review": the sheet addresses the topic but a value the test needs is missing or ambiguous.
- status "not_applicable": the sheet does not address the rule at all.
- evidenceQuote: copy the exact words from the sheet text that support your status (one sentence or line, verbatim,
  no paraphrase, no added words). Use an empty string only for not_applicable.
- confidence: 0 to 1.
- suggestedFix: for fail or needs_review, one concrete sentence telling the designer what to change or clarify.
- reasoning: one short sentence with the numbers you compared, provided vs required (for example "30 in. provided < 36 in. required").

Judge each rule only by its own test. A requirement that belongs to a different rule never makes this rule fail;
that rule reports it. Use only the sheet text and project facts given. Do not invent dimensions. Do the arithmetic
explicitly, and make the status agree with it: if the provided value meets the required value, the status is not "fail";
if the stated values violate the test, the status is "fail". Never fail a rule on a guess about a value the sheet
does not state; use "needs_review" for that.
This is review guidance for the project team, not a legal determination.`;

export function buildUserPrompt(sheet: PlanSheetInput, meta: ProjectMeta, rules: Rule[], contextNotes: string[] = []): string {
  const facts = [
    `Project: ${meta.name}`,
    `Occupancy: ${meta.occupancy.join(', ')}`,
    `Construction type: ${meta.constructionType}`,
    `Stories: ${meta.stories}`,
    `Area: ${meta.areaSqft} sq ft`,
    `Jurisdiction: ${meta.jurisdiction}`,
    `Sprinklered: ${meta.sprinklered ? 'yes, NFPA 13 throughout' : 'no'}`,
  ].join('\n');
  const ruleText = rules
    .map((r) => `- id: ${r.id}\n  citation: ${r.citation}\n  title: ${r.title}\n  test: ${r.test}`)
    .join('\n');
  const ctx = contextNotes.length
    ? `\n\nPROJECT DECISIONS AND RECORDS (from Teamwork Graph; use to explain findings and fixes, never as evidence quotes)\n${contextNotes.map((n) => `- ${n}`).join('\n')}`
    : '';
  return `PROJECT FACTS\n${facts}${ctx}\n\nSHEET ${sheet.sheetId} - ${sheet.title}\n<<<SHEET TEXT\n${sheet.text}\nSHEET TEXT>>>\n\nRULES (${rules.length})\n${ruleText}\n\nCall report_findings with one entry per rule.`;
}

export interface EvaluateOptions {
  provider?: LlmProvider;
  model?: string;
  batchSize?: number;
  onProgress?: (done: number, total: number) => Promise<void> | void;
  contextNotes?: string[];
}

export async function evaluateSheet(sheet: PlanSheetInput, meta: ProjectMeta, rules: Rule[], opts: EvaluateOptions = {}): Promise<ReviewResult> {
  const batchSize = opts.batchSize ?? 6;
  const model = opts.model ?? MODELS.reasoning;
  const batches: Rule[][] = [];
  for (let i = 0; i < rules.length; i += batchSize) batches.push(rules.slice(i, i + batchSize));

  const raw: LlmFinding[] = [];
  const usage = { input: 0, output: 0 };
  let done = 0;
  // Two batches at a time keeps us well under the Forge LLM 100 req/min limit.
  for (let i = 0; i < batches.length; i += 2) {
    const results = await Promise.all(
      batches.slice(i, i + 2).map((batch) =>
        completeStructured({
          schema: BatchSchema,
          toolName: 'report_findings',
          toolDescription: 'Report one code-review finding per rule for this plan sheet.',
          system: SYSTEM_PROMPT,
          user: buildUserPrompt(sheet, meta, batch, opts.contextNotes),
          model,
          maxTokens: 4096,
          provider: opts.provider,
        }),
      ),
    );
    for (const r of results) {
      raw.push(...r.data.findings);
      usage.input += r.usage.input;
      usage.output += r.usage.output;
    }
    done += Math.min(2, batches.length - i);
    await opts.onProgress?.(done, batches.length);
  }

  const projectFacts = `${meta.stories} stories; ${meta.areaSqft} sq ft; occupancy ${meta.occupancy.join(', ')}; ${meta.constructionType}`;
  const { findings, rejected } = validateFindings(raw, rules, sheet.text, { sheetId: sheet.sheetId, projectFacts });
  const order = { fail: 0, needs_review: 1, pass: 2 } as const;
  const sev = { critical: 0, high: 1, medium: 2, low: 3 } as const;
  findings.sort((a, b) => order[a.status] - order[b.status] || sev[a.severity] - sev[b.severity] || b.confidence - a.confidence);
  return { sheetId: sheet.sheetId, rulesChecked: rules.length, findings, rejected, usage, model };
}
