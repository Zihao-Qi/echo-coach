import { z } from "./evaluation-zod";
import type { AnswerAttempt, InterviewQuestion, PreviousAnswer } from "../../domain/interview/practice";
import { collapseWhitespace, evidenceKey, findQuote } from "../../domain/interview/evidence";
import { followUpSchema, parseFollowUp } from "./follow-up-contract";
import type { AnswerEvaluator } from "../ports/answer-evaluator";

export const submissionSchema = z.object({
  questionId: z.string().min(1).max(100),
  answer: z.string().trim().min(20, "Write at least 20 characters so the coach has something to review.").max(10000),
  previousAttemptId: z.uuid().optional(),
  followUpOfAttemptId: z.uuid().optional(),
}).strict();

const TEXT_LIMIT = 3000, EXCERPT_LIMIT = 1000, UNCERTAINTY_LIMIT = 4;
const text = z.string().trim().min(1).max(TEXT_LIMIT);
const criterionSchema = z.object({
  status: z.enum(["effective", "partial", "needs-work", "not-assessable"]),
  observation: text,
  excerpt: z.string().max(EXCERPT_LIMIT),
}).strict();
export const evaluationSchema = z.object({
  // Optional enrichment is parsed separately; a bad proposal must not lose core feedback.
  followUp: z.unknown().optional(),
  comparison: z.object({
    summary: text,
    changes: z.array(z.object({
      kind: z.enum(["improvement", "regression", "neutral"]),
      observation: text,
      beforeExcerpt: z.string().min(1).max(EXCERPT_LIMIT),
      afterExcerpt: z.string().min(1).max(EXCERPT_LIMIT),
    }).strict()).max(3),
    nextFocus: text,
  }).strict().nullable(),
  criteria: z.object({ correctness: criterionSchema, reasoning: criterionSchema, structure: criterionSchema, evidence: criterionSchema }).strict(),
  strengths: z.array(z.object({ observation: text, excerpt: text }).strict()).max(4),
  gaps: z.array(z.object({ observation: text, nextStep: text }).strict()).max(4),
  nextSteps: z.array(text).min(1).max(3),
  uncertainty: z.array(text).max(UNCERTAINTY_LIMIT),
  suggestedAnswer: text,
}).strict();

export const evaluationResponseSchema = evaluationSchema.extend({ followUp: followUpSchema.nullable() });
const NO_STORY_REWRITE = "No automatic personal-story rewrite is provided. Keep your original facts and use the feedback to clarify your own contribution, decisions, and outcome. Add details only if they are true.";
export function parseEvaluation(value: unknown, question: Pick<InterviewQuestion, "track">) {
  // Never expose a model-written behavioral narrative as the candidate's experience. It is replaced
  // before validation, so a long, missing or odd rewrite cannot cost the visitor their feedback.
  const replaceable = question.track === "behavioral" && typeof value === "object" && value !== null && !Array.isArray(value);
  const parsed = evaluationSchema.parse(replaceable ? { ...value, suggestedAnswer: NO_STORY_REWRITE } : value);
  // Checked here, not in the schema: saved history is read with the schema and must stay readable.
  if (parsed.strengths.some((strength) => !collapseWhitespace(strength.excerpt))) throw new Error("Evaluator returned a blank strength quote.");
  return { ...parsed, followUp: parseFollowUp(parsed.followUp) };
}

const UNCHECKED_RATING = "This rating was left out because it couldn't be checked against your answer.";
const UNCHECKED_FEEDBACK = "Some feedback was left out because it couldn't be checked against your answer.";

/** Replaces matching quotes with the candidate's own text, and removes only the feedback that depends on the others. */
function removeUncheckedQuotes(evaluation: ReturnType<typeof parseEvaluation>, question: InterviewQuestion, answer: string, previousAnswer: string) {
  let matched = 0, unmatched = 0, removed = false;
  const count = (ok: boolean) => { if (ok) matched++; else unmatched++; };

  evaluation.strengths = evaluation.strengths.flatMap((strength) => {
    const excerpt = findQuote(answer, strength.excerpt, TEXT_LIMIT);
    count(excerpt !== undefined);
    if (excerpt === undefined) { removed = true; return []; }
    return [{ ...strength, excerpt }];
  });

  for (const key of Object.keys(evaluation.criteria) as (keyof typeof evaluation.criteria)[]) {
    // The application always replaces this one, so its quote says nothing about the rest.
    if (key === "correctness" && question.track === "behavioral") continue;
    const criterion = evaluation.criteria[key];
    if (!collapseWhitespace(criterion.excerpt)) { criterion.excerpt = ""; continue; }
    const excerpt = findQuote(answer, criterion.excerpt, EXCERPT_LIMIT);
    count(excerpt !== undefined);
    if (excerpt !== undefined) criterion.excerpt = excerpt;
    else { evaluation.criteria[key] = { status: "not-assessable", observation: UNCHECKED_RATING, excerpt: "" }; removed = true; }
  }

  let comparable = true;
  for (const change of evaluation.comparison?.changes ?? []) {
    const before = findQuote(previousAnswer, change.beforeExcerpt, EXCERPT_LIMIT);
    const after = findQuote(answer, change.afterExcerpt, EXCERPT_LIMIT);
    const found = before !== undefined && after !== undefined;
    if (collapseWhitespace(change.beforeExcerpt + change.afterExcerpt)) count(found);
    if (!found || (change.kind !== "neutral" && evidenceKey(before) === evidenceKey(after))) { comparable = false; continue; }
    change.beforeExcerpt = before;
    change.afterExcerpt = after;
  }
  // The summary and next focus can repeat a bad claim, so one bad change removes the whole comparison.
  if (!comparable) { evaluation.comparison = null; removed = true; }

  if (unmatched && !matched) throw new Error("Evaluator quotes are not present in the answer.");
  if (removed) evaluation.uncertainty = [...evaluation.uncertainty.slice(0, UNCERTAINTY_LIMIT - 1), UNCHECKED_FEEDBACK];
}

export const PROMPT_VERSION = "question-aware-v5.1-short-behavioral";

export function guardedAttempt(
  question: InterviewQuestion,
  input: z.infer<typeof submissionSchema>,
  evaluator: AnswerEvaluator,
  value: unknown,
  previous?: PreviousAnswer,
  submittedAt = new Date().toISOString(),
): AnswerAttempt {
  const evaluation = parseEvaluation(value, question);
  if (question.origin === "follow-up") evaluation.followUp = null;
  // Identical submissions cannot claim learning gains. First attempts have no baseline.
  if (!previous || collapseWhitespace(previous.answer) === collapseWhitespace(input.answer)) evaluation.comparison = null;
  removeUncheckedQuotes(evaluation, question, input.answer, previous?.answer ?? "");
  // Personal experience cannot be verified mechanically. Feedback/questions remain available.
  if (question.track === "behavioral") {
    evaluation.criteria.correctness = {
      status: "not-assessable", excerpt: "",
      observation: "Personal experience cannot be independently verified from this answer. Feedback evaluates relevance and evidence, not whether achievements occurred.",
    };
  }
  return {
    id: crypto.randomUUID(), questionId: question.id, answer: input.answer,
    rootQuestionId: input.questionId, questionSnapshot: structuredClone(question), followUpOfAttemptId: input.followUpOfAttemptId,
    previousAttemptId: input.previousAttemptId, submittedAt, evaluation,
    provenance: { mode: evaluator.mode, model: evaluator.model, ...(evaluator.thinkingLevel ? { thinkingLevel: evaluator.thinkingLevel } : {}), promptVersion: PROMPT_VERSION, rubricVersion: question.rubric.version, ...(evaluator.usage ? { usage: evaluator.usage } : {}) },
  };
}
