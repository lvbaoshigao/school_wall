<template>
  <Teleport to="body">
    <section v-if="!hasDecision && !preferencesOpen" class="cookie-banner" aria-label="Cookie 使用告知">
      <div>
        <h2>关于 Cookie 的使用</h2>
        <p>我们使用必要 Cookie 维持登录与安全。可选的“保持登录”让你在关闭浏览器后继续登录，最长 30 天。你可以仅允许必要项，或自定义选择。</p>
      </div>
      <div class="cookie-actions">
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="savePreferences(false)">仅必要</button>
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="openPreferences">自定义</button>
        <button type="button" class="btn btn-primary" :disabled="saving" @click="savePreferences(true)">接受全部</button>
      </div>
    </section>
    <aside v-if="error && !preferencesOpen" class="cookie-sync-warning" role="status">
      <p>{{ error }}</p>
      <button type="button" class="btn btn-secondary" :disabled="saving" @click="syncPreferences">重试同步</button>
      <button type="button" class="btn btn-secondary" @click="openPreferences">查看 Cookie 偏好</button>
    </aside>
    <div v-if="preferencesOpen" class="cookie-backdrop" @click.self="closePreferences">
      <section ref="dialog" class="cookie-dialog" role="dialog" aria-modal="true" aria-labelledby="cookie-preferences-title" aria-describedby="cookie-preferences-description">
        <header>
          <h2 id="cookie-preferences-title">Cookie 偏好</h2>
          <button type="button" class="cookie-close" aria-label="关闭 Cookie 偏好" @click="closePreferences">×</button>
        </header>
        <p id="cookie-preferences-description">你可以分别管理以下真实用途。网站目前不设置统计或广告 Cookie。选择仅保存在当前浏览器，不随账号同步。</p>
        <div class="cookie-category">
          <div class="cookie-category-heading"><h3>必要：会话与安全</h3><span>始终启用</span></div>
          <p>用于维持当前浏览器会话的登录、校验请求安全，以及记住你的 Cookie 选择、退出状态和网站设置。Cookie 选择在本浏览器保存 180 天，不随账号同步。</p>
          <p>未同意“保持登录”时，仅保留浏览器会话级认证。浏览器的“恢复上次会话”功能可能保留登录；使用共享设备后请主动退出。</p>
        </div>
        <label class="cookie-category cookie-optional">
          <span class="cookie-category-heading"><span class="cookie-category-title">可选：保持登录</span><input v-model="draftPersistentLogin" type="checkbox" :disabled="saving" /></span>
          <span>关闭浏览器后仍可保持登录，最长为原登录后的 30 天。关闭此项会清除本机的持久登录缓存，并将登录 Cookie 改为仅浏览器会话有效，当前账号仍可继续使用。</span>
        </label>
        <p v-if="error" class="cookie-error" role="alert">{{ error }}</p>
        <p class="cookie-note">可随时从网站的“Cookie 偏好”入口重新打开并撤回。离线撤回会先停用本机持久登录，服务器 Cookie 的变更需联网完成。</p>
        <div class="cookie-actions">
          <button type="button" class="btn btn-secondary" :disabled="saving" @click="savePreferences(false)">仅必要</button>
          <button type="button" class="btn btn-secondary" :disabled="saving" @click="savePreferences(true)">接受全部</button>
          <button type="button" class="btn btn-primary" :disabled="saving" @click="savePreferences(draftPersistentLogin)"><LoadingIndicator v-if="saving" :size="18" decorative />{{ saving ? '正在同步…' : '保存选择' }}</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<script setup>
import LoadingIndicator from './LoadingIndicator.vue'
import { onMounted, ref, watch } from 'vue'
import { useCookieConsent } from '../composables/useCookieConsent.js'
import { useFocusTrap } from '../composables/useFocusTrap.js'
const { hasDecision, persistentLogin, saving, error, preferencesOpen, openPreferences,
  closePreferences, savePreferences, syncPreferences } = useCookieConsent()
const dialog = ref(null)
const draftPersistentLogin = ref(persistentLogin.value)
watch(preferencesOpen, open => { if (open) draftPersistentLogin.value = persistentLogin.value })
watch(persistentLogin, value => { draftPersistentLogin.value = value })
useFocusTrap(preferencesOpen, dialog, closePreferences)
// Also migrates any pre-consent, legacy persistent Cookie to the safe default.
onMounted(syncPreferences)
</script>

<style scoped>
.cookie-banner, .cookie-sync-warning, .cookie-dialog { color: var(--text-primary); background: var(--surface-card-solid); border: 1px solid var(--border-strong); border-radius: var(--radius-lg); box-shadow: var(--shadow-lg); }
.cookie-banner { position: fixed; z-index: var(--z-floating); inset-inline: max(16px, calc((100vw - 1080px) / 2)); bottom: max(16px, env(safe-area-inset-bottom)); padding: 20px; display: flex; align-items: center; gap: 24px; }
.cookie-banner h2, .cookie-dialog h2 { font-size: var(--font-lg); margin: 0 0 8px; }
.cookie-banner p, .cookie-dialog p, .cookie-sync-warning p { margin: 0; color: var(--text-secondary); font-size: var(--font-sm); line-height: 1.7; }
.cookie-actions { display: flex; gap: 8px; flex-wrap: wrap; flex-shrink: 0; }
.cookie-actions .btn, .cookie-sync-warning .btn { min-height: 44px; min-width: 44px; }
.cookie-backdrop { position: fixed; inset: 0; z-index: var(--z-modal); background: var(--overlay); padding: 20px; display: flex; align-items: center; justify-content: center; }
.cookie-dialog { width: min(100%, 640px); max-height: calc(100dvh - 40px); overflow-y: auto; padding: 24px; }
.cookie-dialog header, .cookie-category-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.cookie-close { min-width: 44px; min-height: 44px; border: 0; background: transparent; color: var(--text-secondary); font-size: 28px; cursor: pointer; padding: 0 6px; }
.cookie-category { display: block; margin-top: 16px; padding: 16px; border: 1px solid var(--border); border-radius: var(--radius-md); }
.cookie-category h3, .cookie-category-title { margin: 0; font-size: var(--font-base); font-weight: 600; }
.cookie-category-heading { margin-bottom: 8px; }
.cookie-category-heading > span:last-child { color: var(--text-muted); font-size: var(--font-sm); }
.cookie-category p + p { margin-top: 8px; }
.cookie-optional { cursor: pointer; font-size: var(--font-sm); color: var(--text-secondary); line-height: 1.7; }
.cookie-optional input { width: 20px; height: 20px; accent-color: var(--primary); flex: 0 0 auto; }
.cookie-dialog .cookie-note { margin: 16px 0; }
.cookie-dialog .cookie-error { color: var(--danger); margin-top: 16px; }
.cookie-sync-warning { position: fixed; z-index: var(--z-floating); bottom: 16px; left: 16px; right: 16px; max-width: 640px; padding: 16px; }
.cookie-sync-warning .btn { margin: 12px 8px 0 0; }
@media (max-width: 700px) {
  .cookie-banner { flex-direction: column; align-items: stretch; gap: 16px; padding: 16px; }
  .cookie-actions { justify-content: flex-end; }
  .cookie-backdrop { padding: 12px; }
  .cookie-dialog { padding: 20px; max-height: calc(100dvh - 24px); }
}
</style>
