import { computed, readonly, ref, watch } from 'vue'

const STORAGE_KEY = 'schoolwall.performance-mode'
const MODES = ['auto', 'lite', 'full']

function storedMode() {
  try {
    const value = globalThis.localStorage?.getItem(STORAGE_KEY)
    return MODES.includes(value) ? value : 'auto'
  } catch { return 'auto' }
}

// 只依据设备提供的能力提示，不把所有手机或慢网络都当成低配设备。
export function shouldUseLiteMode({ deviceMemory, hardwareConcurrency, saveData, coarsePointer, mobile } = {}) {
  const limitedMemory = Number.isFinite(deviceMemory) && deviceMemory > 0
  const limitedCores = Number.isFinite(hardwareConcurrency) && hardwareConcurrency > 0
  return saveData === true ||
    (limitedMemory && deviceMemory <= 2) ||
    (limitedCores && hardwareConcurrency <= 2) ||
    ((coarsePointer || mobile) && ((limitedMemory && deviceMemory <= 4) || (limitedCores && hardwareConcurrency <= 4))) || false
}

function detectLiteMode() {
  const nav = globalThis.navigator
  return shouldUseLiteMode({
    deviceMemory: nav?.deviceMemory,
    hardwareConcurrency: nav?.hardwareConcurrency,
    saveData: nav?.connection?.saveData,
    coarsePointer: globalThis.matchMedia?.('(pointer: coarse)').matches,
    mobile: nav?.userAgentData?.mobile,
  })
}

const mode = ref(storedMode())
const automaticLite = ref(detectLiteMode())
export const performanceMode = readonly(mode)
export const isLiteMode = computed(() => mode.value === 'lite' || (mode.value === 'auto' && automaticLite.value))
let disposeProfile = null

export function setPerformanceMode(value) {
  if (!MODES.includes(value)) throw new Error('请选择有效的性能模式')
  mode.value = value
  try {
    if (!globalThis.localStorage) return false
    globalThis.localStorage.setItem(STORAGE_KEY, value)
    return true
  } catch { return false }
}

// 在 mount 之前设置档位，避免首帧先绘制整屏模糊，再切换到流畅模式。
export function initializePerformanceMode() {
  if (disposeProfile) return disposeProfile
  const root = document.documentElement
  const pointer = globalThis.matchMedia?.('(pointer: coarse)')
  const connection = globalThis.navigator?.connection
  const refresh = () => { automaticLite.value = detectLiteMode() }
  const storageChanged = event => {
    if (event.key === STORAGE_KEY || event.key === null) mode.value = storedMode()
  }
  const stop = watch(isLiteMode, lite => { root.dataset.performance = lite ? 'lite' : 'standard' }, { immediate: true, flush: 'sync' })
  connection?.addEventListener?.('change', refresh)
  pointer?.addEventListener?.('change', refresh)
  globalThis.addEventListener?.('storage', storageChanged)
  disposeProfile = () => {
    stop()
    connection?.removeEventListener?.('change', refresh)
    pointer?.removeEventListener?.('change', refresh)
    globalThis.removeEventListener?.('storage', storageChanged)
    delete root.dataset.performance
    disposeProfile = null
  }
  return disposeProfile
}
