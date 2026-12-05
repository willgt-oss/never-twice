// Tokenizer: lowercase ASCII letters and digits, one linear pass, no regex.
// Splits on everything else (underscore, dash, dot, slash, spaces). camelCase
// is split at lower->Upper boundaries so "retryWithBackoff" gives retry, with, backoff.

export const MAX_TOKEN_LEN = 40;
export const MIN_TOKEN_LEN = 2;
export const MAX_QUERY_CHARS = 1000;
export const MAX_QUERY_TOKENS = 32;

/**
 * @param {string} text
 * @param {{ maxTokens?: number }} [opts] stop after this many tokens (total, not unique)
 * @returns {string[]} tokens in order of appearance
 */
export function tokenize(text, opts = {}) {
  const maxTokens = opts.maxTokens ?? Infinity;
  const out = [];
  let start = -1;
  let prevLower = false;
  const n = text.length;
  const flush = (end) => {
    if (start >= 0) {
      const len = end - start;
      if (len >= MIN_TOKEN_LEN && len <= MAX_TOKEN_LEN) {
        out.push(text.slice(start, end).toLowerCase());
      }
      start = -1;
    }
  };
  for (let i = 0; i < n && out.length < maxTokens; i++) {
    const c = text.charCodeAt(i);
    const isLower = c >= 97 && c <= 122;
    const isUpper = c >= 65 && c <= 90;
    const isDigit = c >= 48 && c <= 57;
    if (isLower || isUpper || isDigit) {
      if (isUpper && prevLower) flush(i);
      if (start < 0) start = i;
      prevLower = isLower;
    } else {
      flush(i);
      prevLower = false;
    }
  }
  if (out.length < maxTokens) flush(n);
  return out;
}

/** Count tokens: Map token -> occurrences. */
export function countTokens(tokens) {
  const m = new Map();
  for (const t of tokens) m.set(t, (m.get(t) || 0) + 1);
  return m;
}
