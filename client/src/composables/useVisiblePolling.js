import { computed, ref, toValue, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue'

// All pollers share one visibility listener; the last consumer removes it.
const pageVisible = ref(true)
let visibilityUsers = 0
function updateVisibility() { pageVisible.value = document.visibilityState !== 'hidden' }
function observeVisibility() {
  if (typeof document === 'undefined') return () => {}
  updateVisibility()
  if (visibilityUsers++ === 0) document.addEventListener('visibilitychange', updateVisibility)
  return () => {
    if (--visibilityUsers === 0) document.removeEventListener('visibilitychange', updateVisibility)
  }
}

/**
 * Poll only while mounted, activated and visible. A cycle starts its delay after
 * the previous promise settles, so slow requests never produce overlapping polls.
 * interval may be a number/ref/getter in milliseconds; <= 0 disables repetition.
 * Initial loading stays with the caller unless immediate is true. Returning to a
 * visible/active page always refreshes once, including when repetition is off.
 */
export function useVisiblePolling(callback, { interval = 0, enabled = true, immediate = false, onPause } = {}) {
  const mounted = ref(false)
  const activated = ref(true)
  const isActive = computed(() => mounted.value && activated.value && pageVisible.value && !!toValue(enabled))
  const delay = computed(() => {
    const value = Number(toValue(interval))
    return Number.isFinite(value) && value > 0 ? Math.min(value, 2147483647) : 0
  })
  let timer = null
  let running = null
  let executing = false
  let queued = false
  let initialMount = false
  let releaseVisibility = () => {}

  function clearTimer() {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }
  function restart() {
    clearTimer()
    if (!isActive.value || running || !delay.value) return
    timer = setTimeout(() => { timer = null; backgroundRefresh() }, delay.value)
  }
  function backgroundRefresh() {
    // Callers own their error UI; a rejected poll must not break future cycles.
    refresh().catch(() => {})
  }
  async function refresh() {
    if (!isActive.value) return
    clearTimer()
    if (running) { queued = queued || executing; return running }
    const pending = Promise.resolve().then(() => {
      executing = true
      if (isActive.value) return callback()
    })
    running = pending
    try { return await pending }
    finally {
      running = null
      executing = false
      if (queued && isActive.value) { queued = false; backgroundRefresh() }
      else { queued = false; restart() }
    }
  }

  watch(isActive, active => {
    clearTimer()
    if (!active) { queued = false; onPause?.(); return }
    if (initialMount && !immediate) restart()
    else backgroundRefresh()
  }, { flush: 'sync' })
  watch(delay, restart, { flush: 'sync' })
  onMounted(() => {
    releaseVisibility = observeVisibility()
    initialMount = true
    mounted.value = true
    initialMount = false
  })
  onActivated(() => { activated.value = true })
  onDeactivated(() => { activated.value = false })
  onBeforeUnmount(() => { mounted.value = false; clearTimer(); releaseVisibility() })
  return { isActive, refresh, restart }
}
