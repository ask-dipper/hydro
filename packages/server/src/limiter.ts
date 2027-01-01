// One local listener. Limit both total password guesses and concurrent expensive checks.
export function limiter(max = 30) {
  let start = performance.now(),
    count = 0,
    active = 0
  return async function limited<T>(work: () => Promise<T>) {
    const now = performance.now()
    if (now - start >= 60000) {
      start = now
      count = 0
    }
    if (active >= 4 || count >= max) return undefined
    count++
    active++
    try {
      return await work()
    } finally {
      active--
    }
  }
}
