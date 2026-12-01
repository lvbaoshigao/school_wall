// A small instance-owned LRU. Weights let callers bound retained strings as well
// as entry count; oversized values remain usable without displacing the cache.
export function createBoundedCache({ maxEntries, maxWeight }) {
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || !Number.isFinite(maxWeight) || maxWeight < 0) {
    throw new RangeError('Cache limits must be finite and non-negative with at least one entry')
  }
  const entries = new Map()
  let totalWeight = 0

  function remove(key) {
    const entry = entries.get(key)
    if (!entry) return
    totalWeight -= entry.weight
    entries.delete(key)
  }

  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return undefined
      entries.delete(key)
      entries.set(key, entry)
      return entry.value
    },
    set(key, value, weight) {
      remove(key)
      if (!Number.isFinite(weight) || weight < 0 || weight > maxWeight) return
      entries.set(key, { value, weight })
      totalWeight += weight
      while (entries.size > maxEntries || totalWeight > maxWeight) {
        remove(entries.keys().next().value)
      }
    },
  }
}
