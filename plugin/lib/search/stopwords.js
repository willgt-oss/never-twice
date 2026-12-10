// Common English words that carry no meaning in a search. Used for the query's keyword tokens and ranking weights only;
// an exact-phrase match still sees the whole phrase, including these words.

export const STOP_WORDS = new Set([
  'a', 'about', 'after', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'because', 'been', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its',
  'just', 'me', 'more', 'my', 'no', 'not', 'of', 'on', 'one', 'only', 'or', 'our', 'out', 'over', 'per', 'so', 'some', 'such',
  'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to', 'up', 'us', 'use', 'using',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'would', 'you', 'your',
]);

/** The query tokens that mean something. A need made only of stop words has none: it gets no keyword hits (a file whose name is exactly that phrase still matches as an exact phrase). */
export function meaningful(tokens) {
  return tokens.filter((t) => !STOP_WORDS.has(t));
}
