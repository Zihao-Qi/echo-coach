import { collapseWhitespace } from "../../domain/interview/evidence";
import type { AnswerAttempt } from "../../domain/interview/practice";

export function RetryComparisonPanel({
  attempt,
  previousNumber,
  previousAnswer,
}: {
  attempt: AnswerAttempt;
  previousNumber?: number;
  /** The linked earlier answer, once it has loaded. */
  previousAnswer?: string;
}) {
  if (!attempt.previousAttemptId) return null;
  const comparison = attempt.evaluation.comparison;
  const baseline = previousNumber
    ? `Attempt ${previousNumber}`
    : "your linked earlier attempt";
  if (!comparison)
    return (
      <p className="mt-4 border-b border-line pb-4 text-sm leading-6 text-muted">
        No model comparison is available for this retry.
        {previousAnswer !== undefined &&
          collapseWhitespace(previousAnswer) === collapseWhitespace(attempt.answer) &&
          " An unchanged answer does not demonstrate improvement."}
        {previousAnswer !== undefined && " Compare the submitted answers above."}
      </p>
    );
  return (
    <section
      aria-label="Retry feedback"
      className="mt-4 border-b border-line pb-4"
    >
      {attempt.provenance.mode !== "demo" && (
        <>
          <h4 className="font-display font-bold">
            What changed since {baseline}?
          </h4>
          <p className="mt-2 text-xs text-muted">
            Model assessment of answer changes · not a hiring prediction or
            verification of personal claims
          </p>
          <p className="mt-3 text-sm leading-6">{comparison.summary}</p>
          {comparison.changes.map((change, index) => (
            <article
              key={index}
              className="mt-4 rounded-xl border border-line bg-white p-4"
            >
              <h5 className="text-xs font-bold uppercase tracking-wide text-body">
                {change.kind}
              </h5>
              <p className="mt-2 text-sm leading-6">{change.observation}</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <blockquote className="whitespace-pre-wrap break-words border-l-2 border-line pl-3 text-sm leading-6">
                  <span className="block text-xs font-semibold text-muted">
                    Before
                  </span>
                  “{change.beforeExcerpt}”
                </blockquote>
                <blockquote className="whitespace-pre-wrap break-words border-l-2 border-line pl-3 text-sm leading-6">
                  <span className="block text-xs font-semibold text-muted">
                    After
                  </span>
                  “{change.afterExcerpt}”
                </blockquote>
              </div>
            </article>
          ))}
        </>
      )}
      <p
        className={`${attempt.provenance.mode === "demo" ? "" : "mt-4 "}text-sm leading-6`}
      >
        <strong>Focus for the next retry:</strong> {comparison.nextFocus}
      </p>
    </section>
  );
}
