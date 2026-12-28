// How quoted text is compared with a submitted answer. Letter case always matters: O(n) is not o(n).
// U+0085 (next line) is whitespace that JavaScript's \s leaves out.
export const collapseWhitespace = (value: string) => value.replace(/[\s\u0085]+/g, " ").replace(/^ | $/g, "");
const straighten = (value: string) => value.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
/** Two quotes that differ only like this are the same evidence. */
export const evidenceKey = (value: string) => straighten(collapseWhitespace(value));

/**
 * Finds a model's quote in the candidate's text and returns the candidate's own wording, or undefined.
 * Only quotation-mark style and the length and kind of whitespace may differ.
 */
export function findQuote(source: string, quote: string, maxLength: number): string | undefined {
  const key = evidenceKey(quote);
  if (!key) return undefined;
  let found: string | undefined = quote;
  if (!source.includes(quote)) {
    // One piece per character of the simplified text, so a match there maps back to the original.
    const pieces = source.match(/[\s\u0085]+|[^\s\u0085]/g) ?? [];
    const start = pieces.map((piece) => straighten(piece.replace(/^[\s\u0085]+$/, " "))).join("").indexOf(key);
    found = start < 0 ? undefined : pieces.slice(start, start + key.length).join("");
  }
  return found !== undefined && found.length <= maxLength ? found : undefined;
}
