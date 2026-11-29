import { polygonLoaderPath } from './polygonLoader.js'

// Every loader keeps the supplied polygon geometry and shares its animation phase.
export const INITIAL_LOADER_PATH = polygonLoaderPath(0)

const loaders = new Map()
const visibleLoaders = new Set()
let intersectionObserver
let preferenceObserver
let motionPreference
let frame = 0
let timer = 0
let startedAt = null
let lastUpdatedAt = null
let currentPath = INITIAL_LOADER_PATH
let reduceMotion = false
let lite = false

function cancelPending() {
  if (frame) window.cancelAnimationFrame(frame)
  if (timer) window.clearTimeout(timer)
  frame = 0
  timer = 0
}

function stop() {
  cancelPending()
  startedAt = null
  lastUpdatedAt = null
}

function canAnimate() {
  return visibleLoaders.size > 0 && !document.hidden && !reduceMotion
}

function render(loader, path) {
  if (loader.lastPath === path) return
  loader.path.setAttribute('d', path)
  loader.lastPath = path
}

function requestFrame() {
  timer = 0
  frame = window.requestAnimationFrame(tick)
}

function schedule() {
  // In lite mode, avoid waking a rAF callback on every display refresh as well
  // as halving geometry calculations and SVG writes. The frame still paints in rAF.
  if (lite && lastUpdatedAt !== null) {
    const delay = Math.max(0, 1000 / 30 - (performance.now() - lastUpdatedAt) - 0.5)
    timer = window.setTimeout(requestFrame, delay)
  } else {
    requestFrame()
  }
}

function tick(now) {
  frame = 0
  if (!canAnimate()) {
    stop()
    return
  }

  const interval = 1000 / (lite ? 30 : 60)
  const elapsed = lastUpdatedAt === null ? interval : now - lastUpdatedAt
  if (elapsed >= interval - 0.5) {
    lastUpdatedAt = now - (elapsed >= interval ? elapsed % interval : 0)
    // This is the only geometry calculation per shared frame, regardless of count.
    currentPath = polygonLoaderPath(now - startedAt)
    for (const loader of visibleLoaders) render(loader, currentPath)
  }
  schedule()
}

function updateAnimation() {
  if (!canAnimate()) {
    stop()
    return
  }
  if (frame || timer) return
  if (startedAt === null) startedAt = performance.now()
  schedule()
}

function updatePreferences() {
  const wasLite = lite
  reduceMotion = Boolean(motionPreference?.matches) || document.documentElement.dataset.reduceMotion === 'on'
  lite = document.documentElement.dataset.performance === 'lite'
  if (reduceMotion) {
    currentPath = INITIAL_LOADER_PATH
    for (const loader of loaders.values()) render(loader, currentPath)
  }
  // Apply a changed frame budget immediately without restarting the morph.
  if (wasLite !== lite) cancelPending()
  updateAnimation()
}

function updateVisibility() {
  updateAnimation()
}

function updateLoader(loader) {
  if (loader.active && loader.visible) {
    visibleLoaders.add(loader)
    render(loader, currentPath)
  } else {
    visibleLoaders.delete(loader)
  }
}

function startObservers() {
  motionPreference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  if (motionPreference?.addEventListener) motionPreference.addEventListener('change', updatePreferences)
  else motionPreference?.addListener(updatePreferences)

  if (typeof MutationObserver !== 'undefined') {
    preferenceObserver = new MutationObserver(updatePreferences)
    preferenceObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-reduce-motion', 'data-performance'],
    })
  }
  if (typeof IntersectionObserver !== 'undefined') {
    intersectionObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const loader = loaders.get(entry.target)
        if (!loader?.active) continue
        loader.visible = entry.isIntersecting
        updateLoader(loader)
      }
      updateAnimation()
    })
  }
  document.addEventListener('visibilitychange', updateVisibility)
  updatePreferences()
}

function stopObservers() {
  stop()
  intersectionObserver?.disconnect()
  preferenceObserver?.disconnect()
  if (motionPreference?.removeEventListener) motionPreference.removeEventListener('change', updatePreferences)
  else motionPreference?.removeListener(updatePreferences)
  document.removeEventListener('visibilitychange', updateVisibility)
  intersectionObserver = undefined
  preferenceObserver = undefined
  motionPreference = undefined
  currentPath = INITIAL_LOADER_PATH
}

export function registerLoaderAnimation(path) {
  if (!path || typeof window === 'undefined' || typeof document === 'undefined') {
    return { setActive() {}, dispose() {} }
  }
  if (loaders.size === 0) startObservers()
  const target = path.ownerSVGElement || path
  const loader = { path, target, active: true, visible: !intersectionObserver, lastPath: INITIAL_LOADER_PATH }
  loaders.set(target, loader)
  intersectionObserver?.observe(target)
  updateLoader(loader)
  updateAnimation()
  let disposed = false

  return {
    setActive(active) {
      if (disposed || loader.active === active) return
      loader.active = active
      // A KeepAlive view must be checked again after reentering the document.
      loader.visible = active && !intersectionObserver
      if (active) intersectionObserver?.observe(target)
      else intersectionObserver?.unobserve(target)
      updateLoader(loader)
      updateAnimation()
    },
    dispose() {
      if (disposed) return
      disposed = true
      intersectionObserver?.unobserve(target)
      visibleLoaders.delete(loader)
      loaders.delete(target)
      if (loaders.size === 0) stopObservers()
      else updateAnimation()
    },
  }
}
