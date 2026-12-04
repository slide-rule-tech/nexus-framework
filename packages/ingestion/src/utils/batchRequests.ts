
/**
 * Process an array of items in batches with limited concurrency
 * This prevents overwhelming APIs with too many concurrent requests
 *
 * @param items - Array of items to process
 * @param processor - Async function that processes each item
 * @param concurrency - Maximum number of concurrent requests (default: 15)
 * @param batchDelayMs - Optional delay in milliseconds between batches (default: 0)
 * @returns Array of results in the same order as input items
 */
export async function processInBatches<T, R>({
  items,
  processor,
  concurrency = 15,
  batchDelayMs = 0,
}: {
  items: T[]
  processor: (item: T, index: number) => Promise<R>
  concurrency?: number
  batchDelayMs?: number
}): Promise<R[]> {
  if (items.length === 0) {
    return []
  }

  const results: (R | undefined)[] = new Array(items.length)
  let index = 0

  /**
   * Worker function that processes items until queue is empty
   */
  async function worker(): Promise<void> {
    while (true) {
      const currentIndex = index++

      if (currentIndex >= items.length) {
        break
      }

      const item = items[currentIndex]

      try {
        const result = await processor(item, currentIndex)
        results[currentIndex] = result
      } catch (error) {
        throw error
      }
    }
  }

  // Start worker pool - all workers start immediately
  const workers: Promise<void>[] = []
  const numWorkers = Math.min(concurrency, items.length)

  for (let i = 0; i < numWorkers; i++) {
    workers.push(worker())
  }

  // Wait for all workers to complete
  await Promise.all(workers)

  // Type assertion since all results should be defined at this point
  return results as R[]
}
