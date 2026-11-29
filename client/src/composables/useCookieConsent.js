import { computed, readonly, ref } from 'vue'
import { getCookieConsent, saveCookieConsent, subscribeCookieConsent } from '../utils/cookieConsent.js'
import { getCookieConsentSyncState, subscribeCookieConsentSync, syncCookieConsent } from '../api/index.js'

const preference = ref(getCookieConsent())
const preferencesOpen = ref(false)
const syncState = ref(getCookieConsentSyncState())
subscribeCookieConsent(value => { preference.value = value })
subscribeCookieConsentSync(value => { syncState.value = value })
const hasDecision = computed(() => preference.value !== null)
const persistentLogin = computed(() => preference.value?.persistentLogin === true)
const saving = computed(() => syncState.value.pending)
const error = computed(() => syncState.value.error)

export function openCookiePreferences() { preferencesOpen.value = true }
export function useCookieConsent() {
  async function savePreferences(allowPersistentLogin) {
    // Save immediately even when anonymous or offline, then report server failure honestly.
    saveCookieConsent(allowPersistentLogin)
    try {
      await syncCookieConsent()
      preferencesOpen.value = false
      return true
    } catch { return false }
  }
  return {
    hasDecision, persistentLogin, saving, error,
    preferencesOpen: readonly(preferencesOpen),
    openPreferences: openCookiePreferences,
    closePreferences: () => { preferencesOpen.value = false },
    savePreferences,
    syncPreferences: () => syncCookieConsent().catch(() => false),
  }
}
