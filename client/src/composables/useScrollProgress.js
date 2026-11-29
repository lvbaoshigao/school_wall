// The navigation surface and back-to-top control sample scrollY once per frame.
const scrollObservers = new WeakMap()

export function observeWindowScroll(callback, target = window) {
  let observer = scrollObservers.get(target)
  if (!observer) {
    const callbacks = new Set()
    const doc = target.document
    let frame = null
    function update() {
      frame = null
      if (doc?.visibilityState === 'hidden') return
      const scrollY = target.scrollY
      const offset = Number.isFinite(scrollY) ? scrollY : 0
      for (const subscriber of callbacks) subscriber(offset)
    }
    function schedule() {
      if (doc?.visibilityState !== 'hidden' && frame === null) frame = target.requestAnimationFrame(update)
    }
    function onVisibilityChange() {
      if (doc.visibilityState === 'hidden') {
        if (frame !== null) target.cancelAnimationFrame(frame)
        frame = null
      } else schedule()
    }
    target.addEventListener('scroll', schedule, { passive: true })
    target.addEventListener('pageshow', schedule)
    doc?.addEventListener('visibilitychange', onVisibilityChange)
    observer = { callbacks, stop() {
      target.removeEventListener('scroll', schedule)
      target.removeEventListener('pageshow', schedule)
      doc?.removeEventListener('visibilitychange', onVisibilityChange)
      if (frame !== null) target.cancelAnimationFrame(frame)
      scrollObservers.delete(target)
    } }
    scrollObservers.set(target, observer)
  }
  observer.callbacks.add(callback)
  const scrollY = target.scrollY
  callback(Number.isFinite(scrollY) ? scrollY : 0)
  let subscribed = true
  return () => {
    if (!subscribed) return
    subscribed = false
    observer.callbacks.delete(callback)
    if (!observer.callbacks.size) observer.stop()
  }
}

// Keep continuous progress outside Vue's render cycle.
export function observeScrollProgress(element, target = window) {
  let previous = -1
  return observeWindowScroll(offset => {
    const progress = Math.min(1, Math.max(0, offset / 160))
    if (progress === previous) return
    previous = progress
    element.style.setProperty('--nav-scroll-progress', String(progress))
  }, target)
}
