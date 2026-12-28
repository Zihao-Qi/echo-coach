import { test } from "node:test";
import assert from "node:assert/strict";
import { GenerateContentResponse } from "@google/genai";
import type { AnswerEvaluation } from "../../src/domain/interview/practice";
import { findQuote } from "../../src/domain/interview/evidence";
import { makeFollowUpQuestion } from "../../src/domain/interview/follow-up";
import { evaluateAttempt } from "../../src/application/workflows/evaluate-attempt";
import { EVALUATION_INSTRUCTION, evaluationResult } from "../../src/application/workflows/gemini-evaluation";
import { starterQuestions } from "../../src/content/questions/starter-bank";
import { createKeyHistory, evaluateLocally, HISTORY_SLOT, saveAttempt } from "../../src/features/practice/key/history";
import { activateKey, removeKey } from "../../src/features/practice/key/key-store";
import { DemoPracticeEvaluator } from "../../src/infrastructure/ai/demo/practice-evaluator";
import { GeminiPracticeEvaluator } from "../../src/infrastructure/ai/gemini/practice-evaluator";

const technical = starterQuestions.find((q) => q.track === "swe")!;
const behavioral = starterQuestions.find((q) => q.track === "behavioral")!;
const LIMITS_LINE = "Some feedback was left out because it couldn't be checked against your answer.";
const LEFT_OUT = "This rating was left out because it couldn't be checked against your answer.";
const answer = "I’m responsible for the cache.\n\n🙂 I chose  “write-through” because reads are O(n) without it.";
const earlier = "I'm responsible for the cache. It used O(1) lookups, and I never explained the trade-off.";
const previous = { id: "6873a9a0-b59e-4215-89a8-6e1e5225a931", questionId: technical.id, answer: earlier };

type Patch = Partial<Record<keyof AnswerEvaluation, unknown>>;
async function fixture(patch: Patch = {}, question = technical, text = answer) {
  return { ...await new DemoPracticeEvaluator().evaluate(question, text), strengths: [{ observation: "Names a cache.", excerpt: "the cache" }], uncertainty: [], ...patch };
}
const reply = (value: unknown, finishReason = "STOP", usageMetadata: unknown = { promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 3, totalTokenCount: 6 }) =>
  ({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify(value) }] } }], usageMetadata }) as Parameters<typeof evaluationResult>[0];

/** Runs one simulated response through the server adapter and the browser path, and requires the same feedback. */
async function bothPaths(value: object, { question = technical, text = answer, prior = undefined as typeof previous | undefined, finishReason = "STOP" } = {}) {
  const body = reply(value, finishReason);
  const input = { questionId: question.id, answer: text, ...(prior ? { previousAttemptId: prior.id } : {}) };
  const run = (evaluator: Parameters<typeof evaluateAttempt>[2]) => evaluateAttempt(question, input, evaluator, prior);
  return Promise.allSettled([
    run(new GeminiPracticeEvaluator("test", "unused", async () => Object.assign(new GenerateContentResponse(), body as object))),
    run({ mode: "gemini", model: "test", thinkingLevel: "low", evaluate: async (q) => evaluationResult(body, q).evaluation }),
  ]);
}
type Options = Parameters<typeof bothPaths>[1];
async function evaluate(value: object, options?: Options) {
  const [server, browser] = await bothPaths(value, options);
  if (server.status === "rejected") throw server.reason;
  if (browser.status === "rejected") throw browser.reason;
  assert.deepEqual(server.value.evaluation, browser.value.evaluation);
  return server.value;
}
/** Both paths must refuse the response, each for the expected reason. */
async function rejected(patch: Patch, reason: RegExp, options?: Options) {
  for (const path of await bothPaths(await fixture(patch, options?.question, options?.text), options)) {
    assert.equal(path.status, "rejected");
    if (path.status === "rejected") assert.match(path.reason.message, reason);
  }
}
const UNUSABLE = /couldn't be used/, NO_QUOTES = /quotes are not present/;
const feedback = async (patch: Patch, options?: Options) =>
  (await evaluate(await fixture(patch, options?.question, options?.text), options)).evaluation;
const change = (beforeExcerpt: string, afterExcerpt: string, kind = "improvement") => ({ kind, observation: "Claimed change.", beforeExcerpt, afterExcerpt });
const comparison = (...changes: ReturnType<typeof change>[]) => ({ summary: "Claimed summary.", changes, nextFocus: "Claimed focus." });
const criterion = async (excerpt: string, key = "reasoning") => ({ ...(await new DemoPracticeEvaluator().evaluate(technical, answer)).criteria, [key]: { status: "effective", observation: "Judged.", excerpt } });

test("behavioral feedback survives any suggestedAnswer, for roots and follow-ups", async () => {
  const followUp = makeFollowUpQuestion(behavioral, previous.id, { prompt: "Which decision was yours?", rationale: "Ownership.", focus: "evidence", expectedConcepts: ["Decision"] });
  for (const question of [behavioral, followUp]) for (const length of [2900, 3100, 10000]) {
    const text = "I led the cache work. ".repeat(500).slice(0, length - 1) + ".";
    for (const suggestedAnswer of [text, "No rewrite.", null, undefined, "", 7]) {
      const value = await fixture({ strengths: [{ observation: "Own work.", excerpt: "I led the cache work." }], suggestedAnswer }, question, text);
      const attempt = await evaluate(value, { question, text });
      assert.match(attempt.evaluation.suggestedAnswer, /^No automatic personal-story rewrite is provided\./);
      assert.equal(attempt.provenance.promptVersion, "question-aware-v5.1-short-behavioral");
    }
    await rejected({}, UNUSABLE, { question, text, finishReason: "MAX_TOKENS" });
  }
  assert.match(EVALUATION_INSTRUCTION, /"No rewrite\."/);
  assert.doesNotMatch(EVALUATION_INSTRUCTION, /must be exactly candidateAnswer/);
});

test("key mode's own evaluation path applies both fixes", async (t) => {
  activateKey("synthetic-key", false);
  t.after(removeKey);
  const long = `I’m the owner. ${"I led the cache work. ".repeat(300)}`.trim();
  const replies = [
    reply(await fixture({ strengths: [{ observation: "Own work.", excerpt: "I'm the owner. I led" }], suggestedAnswer: long }, behavioral, long)),
    reply(await fixture({ strengths: [{ observation: "Quoted.", excerpt: "I'm responsible" }], criteria: await criterion("never said") })),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(replies.shift()));
  const story = await evaluateLocally({ questionId: behavioral.id, answer: long }, new AbortController().signal);
  assert.equal(story.evaluation.strengths[0].excerpt, "I’m the owner. I led");
  assert.match(story.evaluation.suggestedAnswer, /^No automatic personal-story rewrite/);
  saveAttempt(story);
  const withoutRewrite = await fixture({ strengths: [{ observation: "Own work.", excerpt: "I led the cache work." }], followUp: null, suggestedAnswer: undefined }, behavioral, long);
  for (const followUpReply of [withoutRewrite, { ...withoutRewrite, suggestedAnswer: null }, { ...withoutRewrite, suggestedAnswer: long }]) {
    replies.unshift(reply(followUpReply));
    const followUp = await evaluateLocally({ questionId: behavioral.id, answer: long, followUpOfAttemptId: story.id }, new AbortController().signal);
    assert.equal(followUp.questionId, `followup:${story.id}`);
    assert.match(followUp.evaluation.suggestedAnswer, /^No automatic personal-story rewrite/);
  }
  const repaired = await evaluateLocally({ questionId: technical.id, answer }, new AbortController().signal);
  assert.equal(repaired.evaluation.strengths[0].excerpt, "I’m responsible");
  assert.equal(repaired.evaluation.criteria!.reasoning.observation, LEFT_OUT);
  replies.push(reply(await fixture({ strengths: [{ observation: "Invented.", excerpt: "never said" }] })));
  await assert.rejects(evaluateLocally({ questionId: technical.id, answer }, new AbortController().signal), UNUSABLE);
  assert.equal(fetch.mock.callCount(), 6);
});

test("technical suggested answers keep their limits", async () => {
  for (const suggestedAnswer of ["x".repeat(3001), null, undefined]) await rejected({ suggestedAnswer }, UNUSABLE);
  assert.equal((await feedback({ suggestedAnswer: "Use a cache." })).suggestedAnswer, "Use a cache.");
});

test("quotes match despite quotation marks and whitespace, and store the candidate's own text", async () => {
  for (const [quote, own] of [
    ["the cache", "the cache"],
    ["I'm responsible", "I’m responsible"],
    ["the cache. 🙂 I chose", "the cache.\n\n🙂 I chose"],
    ['\n🙂 I chose "write-through"  because ', "🙂 I chose  “write-through” because"],
  ]) {
    const result = await feedback({ strengths: [{ observation: "Quoted.", excerpt: quote }], criteria: await criterion(quote) });
    assert.equal(result.strengths[0].excerpt, own);
    assert.equal(result.criteria!.reasoning.excerpt, own);
    assert.ok(answer.includes(own));
    assert.deepEqual(result.uncertainty, []);
  }
});

test("changed words, case, missing spaces and pattern characters do not match", async () => {
  for (const quote of ["I'm accountable", "reads are o(n)", "i’m responsible", "thecache", "writethrough", "the.cache", "O(n) .*", "[cache", "O(n  missing", "$&"]) {
    const result = await feedback({ criteria: await criterion(quote) });
    assert.equal(result.criteria!.reasoning.excerpt, "", quote);
    assert.equal(result.criteria!.reasoning.observation, LEFT_OUT);
  }
  assert.equal((await feedback({ criteria: await criterion("reads  are\nO(n)") })).criteria!.reasoning.excerpt, "reads are O(n)");
});

test("long quotes in long answers are matched quickly", () => {
  const quote = "I do it on my own so we can go to an API by ".repeat(65).trim();
  const own = quote.replace(" ", "  ");
  const text = "I do it on my own so ".repeat(330) + own;
  const cases: [string, string, string | undefined][] = [
    [text, quote, own],
    ["a ".repeat(4999) + "aa", "a ".repeat(1499) + "b", undefined],
    ["a" + " ".repeat(9998) + "b", "a b", undefined],
    ["’".repeat(10000), "'".repeat(2999) + "x", undefined],
  ];
  const started = performance.now();
  for (const [source, wanted, expected] of cases) for (let i = 0; i < 14; i++) assert.equal(findQuote(source, wanted, 3000), expected);
  // Fourteen quotes is the most one evaluation can hold. This takes milliseconds; the limit only catches a runaway search.
  assert.ok(performance.now() - started < 2000);
});

test("a Unicode next-line character counts as whitespace", async () => {
  const text = "I used a hash\u0085map for lookup.", prior = { ...previous, answer: "I used a hash map for quick lookup." };
  const strengths = [{ observation: "Quoted.", excerpt: "a hash map" }];
  assert.equal((await feedback({ strengths }, { text })).strengths[0].excerpt, "a hash\u0085map");
  assert.equal((await feedback({ strengths, comparison: comparison(change("hash map", "hash\u0085map")) }, { text, prior })).comparison, null);
  assert.equal((await feedback({ strengths, criteria: await criterion("\u0085") }, { text })).criteria!.reasoning.excerpt, "");
  for (const excerpt of ["\u0085", " \n"]) await rejected({ strengths: [...strengths, { observation: "Blank.", excerpt }] }, UNUSABLE, { text });
});

test("a bad strength or criterion removes only itself and says so once", async () => {
  const kept = { observation: "Names a cache.", excerpt: "the cache" };
  const strength = await feedback({ strengths: [kept, { observation: "Invented.", excerpt: "never said" }] });
  assert.deepEqual(strength.strengths, [kept]);
  assert.deepEqual(strength.uncertainty, [LIMITS_LINE]);
  const rating = await feedback({ criteria: await criterion("never said"), strengths: [kept, { observation: "Invented.", excerpt: "nor this" }] });
  assert.deepEqual(rating.criteria!.reasoning, { status: "not-assessable", observation: LEFT_OUT, excerpt: "" });
  assert.deepEqual(rating.uncertainty, [LIMITS_LINE]);
  const allStrengths = await feedback({ strengths: [{ observation: "Invented.", excerpt: "never said" }], criteria: await criterion("the cache") });
  assert.deepEqual(allStrengths.strengths, []);
  const full = await feedback({ strengths: [kept, { observation: "Invented.", excerpt: "never said" }], uncertainty: ["1", "2", "3", "4"] });
  assert.deepEqual(full.uncertainty, ["1", "2", "3", LIMITS_LINE]);
});

test("one bad retry change removes the whole comparison", async () => {
  const good = change("O(1) lookups", "reads are O(n)", "regression");
  for (const bad of [
    change("never said", "the cache"), change("the cache", "never said"),
    change("reads are O(n)", "O(1) lookups"), // swapped
    change("   ", "the cache"), change("the cache", " \n"),
    change("the cache", "the  cache"), // identical evidence
    change("I'm responsible", "I'm responsible"), // differs only by the candidate's apostrophe
  ]) {
    const result = await feedback({ comparison: comparison(good, bad) }, { prior: previous });
    assert.equal(result.comparison, null, JSON.stringify(bad));
    assert.deepEqual(result.uncertainty, [LIMITS_LINE]);
    assert.doesNotMatch(JSON.stringify(result), /Claimed/);
  }
  const reversed = await feedback({ comparison: comparison(change("I’m responsible", "I’m responsible")), strengths: [{ observation: "Quoted.", excerpt: "the cache" }] }, { text: earlier, prior: { ...previous, answer } });
  assert.equal(reversed.comparison, null);
  const valid = await feedback({ comparison: comparison(good, change("I’m responsible", "I'm responsible", "neutral")) }, { prior: previous });
  assert.equal(valid.comparison!.changes.length, 2);
  assert.deepEqual([valid.comparison!.changes[1].beforeExcerpt, valid.comparison!.changes[1].afterExcerpt], ["I'm responsible", "I’m responsible"]);
  assert.deepEqual(valid.uncertainty, []);
});

test("feedback with quotes that all fail is rejected", async () => {
  const none = { strengths: [] };
  await rejected({ strengths: [{ observation: "Invented.", excerpt: "never said" }] }, NO_QUOTES);
  await rejected({ ...none, criteria: await criterion("never said") }, NO_QUOTES);
  await rejected({ ...none, comparison: comparison(change("the cache", "never said")) }, NO_QUOTES, { prior: previous });
  // A retry change counts as matching only if both quotes do.
  const retryOnly = await feedback({ strengths: [{ observation: "Invented.", excerpt: "never said" }], comparison: comparison(change("O(1) lookups", "reads are O(n)")) }, { prior: previous });
  assert.equal(retryOnly.comparison!.changes.length, 1);
  assert.deepEqual(retryOnly.strengths, []);
  // No quotes at all is accepted, as before. A whitespace-only criterion quote is no quote.
  const blank = await feedback({ ...none, criteria: await criterion("  \n") });
  assert.equal(blank.criteria!.reasoning.excerpt, "");
  assert.equal(blank.criteria!.reasoning.status, "effective");
  assert.deepEqual(blank.uncertainty, []);
});

test("a behavioral content-accuracy quote is ignored rather than counted", async () => {
  const criteria = await criterion("never said", "correctness");
  const result = await feedback({ criteria }, { question: behavioral });
  assert.match(result.criteria!.correctness.observation, /Personal experience cannot be independently verified/);
  assert.deepEqual(result.uncertainty, []);
  assert.deepEqual((await feedback({ criteria, strengths: [] }, { question: behavioral })).strengths, []);
  await rejected({ criteria: await criterion("the cache", "correctness"), strengths: [{ observation: "Invented.", excerpt: "never said" }] }, NO_QUOTES, { question: behavioral });
});

test("clearing a comparison that never applied is not reported, but other removals are", async () => {
  const invented = comparison(change("never said", "never said"));
  const same = { ...previous, answer: answer.replaceAll(" ", "  ") };
  for (const prior of [undefined, same]) {
    const clean = await feedback({ comparison: invented }, { prior });
    assert.equal(clean.comparison, null);
    assert.deepEqual(clean.uncertainty, []);
    const repaired = await feedback({ comparison: invented, strengths: [{ observation: "Quoted.", excerpt: "the cache" }, { observation: "Invented.", excerpt: "never said" }] }, { prior });
    assert.deepEqual(repaired.uncertainty, [LIMITS_LINE]);
  }
});

test("restored quotes that outgrow their field do not match", async () => {
  const spaced = (length: number) => "a" + " ".repeat(length - 2) + "b";
  for (const [length, fits] of [[1000, true], [1001, false]] as const) {
    const text = `${spaced(length)} is the cache answer`;
    const result = await feedback({ criteria: await criterion("a b") }, { text });
    assert.equal(result.criteria!.reasoning.excerpt.length, fits ? length : 0);
    const prior = { ...previous, answer: `${text} before` };
    const retry = await feedback({ comparison: comparison(change("a b is", "a b is the", "neutral")) }, { text, prior });
    assert.equal(retry.comparison, null);
    const short = await feedback({ comparison: comparison(change("a b", "a b", "neutral")) }, { text, prior });
    assert.equal(short.comparison?.changes[0].afterExcerpt.length, fits ? length : undefined);
  }
  for (const [length, count] of [[3000, 2], [3001, 1]] as const) {
    const result = await feedback({ strengths: [{ observation: "Kept.", excerpt: "the cache" }, { observation: "Long.", excerpt: "a b" }] }, { text: `${spaced(length)} is the cache answer` });
    assert.equal(result.strengths.length, count);
  }
});

test("invalid token counts drop the whole usage group", async () => {
  const value = await fixture();
  assert.deepEqual(evaluationResult(reply(value), technical).usage, { inputTokens: 1, outputTokens: 2, thinkingTokens: 3, totalTokens: 6 });
  assert.deepEqual(evaluationResult(reply(value, "STOP", { promptTokenCount: 1 }), technical).usage, { inputTokens: 1, outputTokens: 0, thinkingTokens: 0, totalTokens: 0 });
  assert.equal(evaluationResult(reply(value, "STOP", []), technical).usage, undefined);
  for (const bad of ["12", {}, Infinity, NaN, null, -5]) assert.equal(evaluationResult(reply(value, "STOP", { promptTokenCount: 1, totalTokenCount: bad }), technical).usage, undefined);
});

test("a record that can't be read back never spoils saved key-mode history", async () => {
  const entries = new Map<string, string>();
  const store = () => ({ getItem: (k: string) => entries.get(k) ?? null, setItem: (k: string, v: string) => void entries.set(k, v) });
  const value = await fixture({ strengths: [{ observation: "Quoted.", excerpt: "I'm responsible" }, { observation: "Invented.", excerpt: "never said" }], criteria: await criterion("never said"), uncertainty: ["1", "2", "3", "4"] });
  const first = await evaluate(value), broken = structuredClone(await evaluate(value)), last = await evaluate(value);
  broken.evaluation.uncertainty.push("a fifth entry");
  // An attempt saved before this prompt version.
  const older = { ...structuredClone(first), id: crypto.randomUUID(), provenance: { ...first.provenance, promptVersion: "question-aware-v5-follow-ups" } };
  // The previous version accepted this quote. A stricter check today must not hide the whole saved history.
  older.evaluation.strengths.push({ observation: "Formatting.", excerpt: "\u0085" });
  entries.set(HISTORY_SLOT, JSON.stringify([older]));
  const local = createKeyHistory(store);
  local.saveAttempt(first);
  const before = entries.get(HISTORY_SLOT);
  local.saveAttempt(broken);
  assert.match(local.historyNotice(), /can't be saved for a refresh/);
  assert.equal(entries.get(HISTORY_SLOT), before);
  assert.equal(local.localHistory().length, 3);
  local.saveAttempt(last);
  assert.equal(local.historyNotice(), "");
  assert.equal(local.localHistory().length, 4);
  const fresh = createKeyHistory(store);
  assert.deepEqual(fresh.localHistory().map((a) => a.id), [older.id, first.id, last.id]);
  assert.equal(fresh.historyNotice(), "");
  assert.deepEqual(fresh.localHistory()[0], JSON.parse(JSON.stringify(older)));
  assert.deepEqual(fresh.localHistory()[1].evaluation, first.evaluation);
});
