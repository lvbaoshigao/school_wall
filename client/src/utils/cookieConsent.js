// 只声明网站实际使用的类别；偏好本身是记住用户选择所需的本机设置。
export const COOKIE_CONSENT_KEY = 'school-wall:cookie-consent'
export const COOKIE_CONSENT_VERSION = 1
export const COOKIE_CONSENT_MAX_AGE = 180 * 24 * 60 * 60 * 1000
const listeners = new Set()

export function parseCookieConsent(raw, now = Date.now()) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!value || Array.isArray(value) || value.version !== COOKIE_CONSENT_VERSION ||
        typeof value.persistentLogin !== 'boolean' || !Number.isSafeInteger(value.savedAt) ||
        value.savedAt > now || now - value.savedAt >= COOKIE_CONSENT_MAX_AGE) return null
    return { version: COOKIE_CONSENT_VERSION, persistentLogin: value.persistentLogin, savedAt: value.savedAt }
  } catch { return null }
}

function readPreference() {
  try { return parseCookieConsent(globalThis.localStorage?.getItem(COOKIE_CONSENT_KEY)) } catch { return null }
}
let preference = readPreference()
let expiryTimer = null
// Browsers clamp larger delays to a signed 32-bit integer; use only one timer,
// scheduling the remaining segment rather than polling or syncing each request.
const MAX_TIMEOUT_DELAY = 2 ** 31 - 1
function schedulePreferenceExpiry() {
  if (expiryTimer !== null) clearTimeout(expiryTimer)
  expiryTimer = null
  if (!preference || typeof window === 'undefined' || typeof setTimeout !== 'function') return
  const remaining = preference.savedAt + COOKIE_CONSENT_MAX_AGE - Date.now()
  if (!parseCookieConsent(preference)) {
    preference = null
    publish()
    return
  }
  expiryTimer = setTimeout(() => {
    expiryTimer = null
    schedulePreferenceExpiry()
  }, Math.min(remaining, MAX_TIMEOUT_DELAY))
  // Node-based component tests may provide real timers; do not keep the process alive.
  expiryTimer?.unref?.()
}
export function getCookieConsent() { return parseCookieConsent(preference) }
export function hasPersistentLoginConsent() { return getCookieConsent()?.persistentLogin === true }
export function cookieConsentHeader() { return hasPersistentLoginConsent() ? 'v1:persistent' : 'v1:necessary' }
export function subscribeCookieConsent(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish() { for (const listener of listeners) listener(getCookieConsent()) }
export function saveCookieConsent(persistentLogin) {
  if (typeof persistentLogin !== 'boolean') throw new TypeError('请选择有效的 Cookie 偏好')
  preference = { version: COOKIE_CONSENT_VERSION, persistentLogin, savedAt: Date.now() }
  try { globalThis.localStorage?.setItem(COOKIE_CONSENT_KEY, JSON.stringify(preference)) } catch { /* 存储禁用时仅本页有效。 */ }
  schedulePreferenceExpiry()
  publish()
  return getCookieConsent()
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.storageArea && event.storageArea !== globalThis.localStorage) return
    if (event.key !== COOKIE_CONSENT_KEY && event.key !== null) return
    preference = event.key === null ? null : parseCookieConsent(event.newValue)
    schedulePreferenceExpiry()
    publish()
  })
  // Also recheck after background throttling, device sleep or system clock changes.
  window.addEventListener('focus', () => {
    const next = readPreference()
    if (JSON.stringify(next) !== JSON.stringify(preference)) {
      preference = next
      schedulePreferenceExpiry()
      publish()
    } else schedulePreferenceExpiry()
  })
}
schedulePreferenceExpiry()
