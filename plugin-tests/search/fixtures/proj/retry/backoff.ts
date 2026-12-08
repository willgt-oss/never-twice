// Retry a failing call with exponential backoff and jitter.
export async function retryWithBackoff<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  let delay = 100;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, delay + Math.random() * delay));
      delay *= 2; // exponential backoff
    }
  }
  throw new Error('unreachable');
}
