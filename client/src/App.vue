<script setup>
import { ref, computed, onMounted, onBeforeUnmount, provide, watch, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { useUserStore } from './stores/user'
import { useWallStore } from './stores/wall'
import { useSettingsStore } from './stores/settings'
import Navbar from './components/Navbar.vue'
import ToastContainer from './components/ToastContainer.vue'
import BackToTop from './components/BackToTop.vue'
import PublishFab from './components/PublishFab.vue'
import CookieConsent from './components/CookieConsent.vue'
import api, { readStorage, writeStorage, restoreSession } from './api'
import Icon from './components/Icon.vue'
import { useFocusTrap } from './composables/useFocusTrap'
import { useToast } from './composables/useToast'
import { focusIfActive } from './utils/focus.js'
import { isLiteMode } from './utils/performance'

const userStore = useUserStore()
const wallStore = useWallStore()
const settingsStore = useSettingsStore()
const route = useRoute()
const mainRef = ref(null)
// 身份或校园墙变化时销毁旧缓存，避免显示前一会话的私信与帖子。
const cacheScope = computed(() => [userStore.sessionRevision, userStore.user?.id || 'guest', wallStore.currentWallId || 'none'].join(':'))
watch(() => route.path, async () => {
  await nextTick()
  focusIfActive(mainRef.value)
})

// 主页要用三栏（左分类 / 帖子 / 右墙介绍），需要比其它页面更宽的容器；
// 其余页面维持 1000px 单栏，避免正文行宽过长。
const isWideLayout = computed(() => route.name === 'Home')
const isConversationLayout = computed(() => ['Chat', 'ChatRoom', 'TreeHoleChat'].includes(route.name))
const isSettingsLayout = computed(() => route.name === 'Settings')
const toast = useToast()
const themeSaving = ref(false)
const mounted = ref(false)

const wallpaperUrl = ref('')
const wallpaperLoaded = ref(false)
const wallpaperImageRef = ref(null)
const wallpaperRenderRequest = ref(0)
const wallpaperNotice = ref('')
const wallpaperLoading = ref(false)
const wallpaperCopyright = ref('')
const showWallpaperPicker = ref(false)
const wallpaperPicker = ref(null)
const wallpaperModes = [
  { value: 'bing', label: '必应每日', description: '每日风景，按日期浏览近期图片', icon: 'sun' },
  { value: 'bing-random', label: '必应近期随机', description: '从近期八张风景中随机挑选', icon: 'compass' },
  { value: 'local', label: '站点图库', description: '浏览站点提供的全部本地图片', icon: 'image' },
  { value: 'mixed', label: '混合轮换', description: '在必应风景和站点图库之间切换', icon: 'refresh' },
  { value: 'builtin', label: '内置精选', description: '直接使用随站发布的四张壁纸', icon: 'school' },
]
const wallpaperChoiceKey = 'school-wall:wallpaper-choice:v1'
function restoreWallpaperChoice() {
  try {
    const value = JSON.parse(readStorage(wallpaperChoiceKey) || 'null')
    return value && wallpaperModes.some(mode => mode.value === value.mode) && ['bing', 'local'].includes(value.baseSource) ? { mode: value.mode, baseSource: value.baseSource } : null
  } catch { return null }
}
const wallpaperChoice = ref(restoreWallpaperChoice())
useFocusTrap(showWallpaperPicker, wallpaperPicker, () => { showWallpaperPicker.value = false })
// 随项目发布的有限兜底资源；不依赖壁纸元数据 API。
const localWallpaperFallbacks = ['/rele/1.jpg', '/rele/2.jpg', '/rele/3.jpg', '/rele/4.png']
const systemTheme = window.matchMedia?.('(prefers-color-scheme: dark)')
const systemDark = ref(systemTheme?.matches || false)
// 初始化期间只读本地兼容值；迁移与持久化都由设置 store 负责。
const themeMode = computed(() => {
  if (settingsStore.themeModeInitialized) return settingsStore.prefs.theme_mode
  const savedMode = readStorage('theme_mode')
  if (['system', 'light', 'dark'].includes(savedMode)) return savedMode
  const legacy = readStorage('theme')
  return legacy === 'light' || legacy === 'dark' ? legacy : 'system'
})
const currentTheme = computed(() => themeMode.value === 'system' ? (systemDark.value ? 'dark' : 'light') : themeMode.value)
const wallpaperEnabled = computed(() => settingsStore.prefs.wallpaper_enabled !== false && !isLiteMode.value)
const wallpaperBaseSource = computed(() => settingsStore.prefs.wallpaper_source === 'local' ? 'local' : 'bing')
// 扩展模式仅是当前浏览器的选图策略，API 与账号偏好仍只接收 bing / local。
const wallpaperSource = computed(() => wallpaperChoice.value?.baseSource === wallpaperBaseSource.value ? wallpaperChoice.value.mode : wallpaperBaseSource.value)
const wallpaperModeLabel = computed(() => wallpaperModes.find(mode => mode.value === wallpaperSource.value)?.label || '必应每日')
watch(wallpaperBaseSource, (source, previous) => {
  if (source !== previous && !wallpaperInitializing) { wallpaperChoice.value = null; writeStorage(wallpaperChoiceKey, null) }
})
const wallpaperNoticeMessage = computed(() => {
  if (wallpaperNotice.value === 'fallback') return '必应壁纸暂不可用，已改用本地壁纸。'
  if (wallpaperNotice.value === 'local-fallback') return '壁纸服务暂不可用，已使用内置本地壁纸。'
  if (wallpaperNotice.value === 'retained') return '壁纸加载失败，已保留当前壁纸。'
  if (wallpaperNotice.value === 'unavailable') return '壁纸暂不可用，已显示主题背景。'
  return ''
})
let wallpaperRequest = 0
let wallpaperAbort = null
let wallpaperPreloadCancel = null
let wallpaperInitializing = false
let wallpaperIndex = 0
let wallpaperTotal = 0
const wallpaperActualSource = ref('bing')
const wallpaperPositions = { bing: { index: 0, total: 0 }, local: { index: 0, total: 0 }, builtin: { index: 0, total: 4 } }
let wallpaperAttemptedUrls = new Set()
let wallpaperAttemptedSources = new Set()

async function setThemeMode(mode) {
  if (!['system', 'light', 'dark'].includes(mode) || themeSaving.value) return false
  themeSaving.value = true
  try {
    const saved = await (settingsStore.setThemeMode ? settingsStore.setThemeMode(mode) : settingsStore.setPref('theme_mode', mode))
    if (!saved) toast.error(settingsStore.saveError || '主题保存失败，请重试')
    return saved
  } catch {
    toast.error('主题保存失败，请重试')
    return false
  } finally { themeSaving.value = false }
}
function toggleTheme() {
  return setThemeMode(currentTheme.value === 'dark' ? 'light' : 'dark')
}
function onSystemThemeChange(event) { systemDark.value = event.matches }
watch(currentTheme, applyTheme, { immediate: true })

function applyTheme() {
  if (currentTheme.value === 'light') {
    document.body.classList.add('light-theme')
  } else {
    document.body.classList.remove('light-theme')
  }
  document.documentElement.style.colorScheme = currentTheme.value
  const color = getComputedStyle(document.body).getPropertyValue('--bg-deep').trim()
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
}

provide('theme', { current: currentTheme, toggle: toggleTheme, mode: themeMode, setMode: setThemeMode })

// 同一套变量供私聊、匿名聊天及短屏菜单消费，缩放时不把 pinch zoom 当作软键盘。
let viewportFrame = 0
const viewportProperties = ['--visual-viewport-height', '--visual-viewport-width', '--visual-viewport-offset-top', '--keyboard-inset-bottom']
function updateViewport() {
  viewportFrame = 0
  const viewport = window.visualViewport
  const height = Math.max(0, viewport?.height ?? window.innerHeight)
  const width = Math.max(0, viewport?.width ?? window.innerWidth)
  const top = Math.max(0, viewport?.offsetTop || 0)
  const scale = viewport?.scale || 1
  const inset = Math.abs(scale - 1) < 0.05 ? Math.max(0, window.innerHeight - height - top) : 0
  const editing = document.activeElement?.matches?.('textarea, input:not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]), [contenteditable="true"]')
  const root = document.documentElement
  const values = [height, width, top, inset]
  viewportProperties.forEach((name, index) => {
    const value = values[index] + 'px'
    if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value)
  })
  const keyboardOpen = editing && inset > 120 ? 'on' : 'off'
  if (root.dataset.keyboardOpen !== keyboardOpen) root.dataset.keyboardOpen = keyboardOpen
}
function scheduleViewport() {
  if (!viewportFrame) viewportFrame = window.requestAnimationFrame(updateViewport)
}
watch(isConversationLayout, conversation => {
  document.documentElement.dataset.appLayout = conversation ? 'conversation' : 'page'
}, { immediate: true })
watch([wallpaperEnabled, wallpaperSource], ([enabled]) => {
  if (enabled && mounted.value && !wallpaperInitializing) scheduleWallpaper()
  else if (!enabled) {
    wallpaperRequest++
    cancelScheduledWallpaper()
    cancelWallpaperWork()
    wallpaperUrl.value = ''
    wallpaperLoaded.value = false
    wallpaperNotice.value = ''
    wallpaperTotal = 0
    wallpaperLoading.value = false
    showWallpaperPicker.value = false
  }
}, { flush: 'sync' })

let wallpaperIdle = null
let wallpaperDelay = null
function cancelScheduledWallpaper() {
  if (wallpaperIdle !== null) window.cancelIdleCallback?.(wallpaperIdle)
  if (wallpaperDelay !== null) clearTimeout(wallpaperDelay)
  wallpaperIdle = wallpaperDelay = null
}
function scheduleWallpaper() {
  cancelScheduledWallpaper()
  if (wallpaperAbort) { wallpaperRequest++; cancelWallpaperWork() }
  if (!mounted.value || !wallpaperEnabled.value || wallpaperInitializing || document.hidden) return
  const load = () => {
    wallpaperIdle = wallpaperDelay = null
    if (mounted.value && wallpaperEnabled.value && !document.hidden) getRandomWallpaper()
  }
  if (window.requestIdleCallback) wallpaperIdle = window.requestIdleCallback(load, { timeout: 1600 })
  else wallpaperDelay = setTimeout(load, 300)
}
function changeWallpaper() {
  if (isLiteMode.value) {
    toast.info('流畅模式已暂停壁纸，可在设置 → 外观切换本机性能模式。')
    return
  }
  if (!wallpaperEnabled.value) { toast.info('壁纸已关闭，可在设置 → 外观中开启。'); return }
  showWallpaperPicker.value = true
}
function selectWallpaperMode(mode, index) {
  if (!wallpaperModes.some(option => option.value === mode) || !wallpaperEnabled.value) return
  wallpaperChoice.value = { mode, baseSource: wallpaperBaseSource.value }
  writeStorage(wallpaperChoiceKey, JSON.stringify(wallpaperChoice.value))
  cancelScheduledWallpaper()
  getRandomWallpaper(false, false, false, index)
}
function nextWallpaper() {
  cancelScheduledWallpaper()
  getRandomWallpaper(true)
}
function onVisibilityChange() {
  if (document.hidden) {
    cancelScheduledWallpaper()
    if (wallpaperAbort) { wallpaperRequest++; cancelWallpaperWork() }
  } else if (!wallpaperLoaded.value) scheduleWallpaper()
}

function cancelWallpaperWork() {
  wallpaperLoading.value = false
  wallpaperAbort?.abort()
  wallpaperAbort = null
  wallpaperPreloadCancel?.()
  wallpaperPreloadCancel = null
}

function safeWallpaperUrl(value) {
  if (typeof value !== 'string') throw new Error('Missing wallpaper URL')
  if (/(?:^|[/\\])(?:\.|%2e){1,2}(?=[/\\?#]|$)/i.test(value)) throw new Error('Invalid wallpaper path')
  const url = new URL(value, window.location.origin)
  if (url.origin !== window.location.origin || url.username || url.password || url.search || url.hash) throw new Error('Invalid wallpaper origin')
  const bing = /^\/api\/wallpaper\/image\/[a-f0-9]{64}\.jpg$/.test(url.pathname)
  const local = /^\/rele\/[^/]+\.(jpe?g|png|gif|webp|bmp)$/i.test(url.pathname) ||
    /^\/rele\/optimized\/local-[a-f0-9]{64}\.webp$/.test(url.pathname)
  const name = decodeURIComponent(url.pathname.split('/').pop())
  if ((!bing && !local) || /[/\\\u0000-\u001f]/.test(name) || name.startsWith('.')) throw new Error('Invalid wallpaper path')
  return url.href
}

function preloadWallpaper(url) {
  return new Promise((resolve, reject) => {
    const image = new window.Image()
    image.decoding = 'async'
    image.fetchPriority = 'low'
    let finished = false
    const finish = error => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      image.onload = image.onerror = null
      if (wallpaperPreloadCancel === cancel) wallpaperPreloadCancel = null
      if (error) { image.removeAttribute?.('src'); reject(error) }
      else resolve()
    }
    const cancel = () => finish(new Error('Wallpaper request superseded'))
    const timer = setTimeout(() => finish(new Error('Wallpaper image timed out')), 6000)
    wallpaperPreloadCancel = cancel
    image.onload = async () => {
      try { if (image.decode) await image.decode(); finish() }
      catch { finish(new Error('Wallpaper image cannot be decoded')) }
    }
    image.onerror = () => finish(new Error('Wallpaper image failed to load'))
    image.src = url
    if (image.complete && image.naturalWidth > 0) image.onload()
  })
}

async function getRandomWallpaper(rotate = false, forceLocal = false, recovering = false, selectedIndex) {
  if (!wallpaperEnabled.value || !mounted.value) return
  const requestId = ++wallpaperRequest
  cancelWallpaperWork()
  const controller = new AbortController()
  wallpaperAbort = controller
  wallpaperLoading.value = true
  // 渲染失败的恢复沿用本轮记录，每个来源、URL 最多尝试一次，避免 error 重试循环。
  if (!recovering) {
    wallpaperAttemptedUrls = new Set()
    wallpaperAttemptedSources = new Set()
  }
  const attemptedUrls = wallpaperAttemptedUrls
  const attemptedSources = wallpaperAttemptedSources
  const isCurrent = () => requestId === wallpaperRequest && wallpaperEnabled.value && mounted.value && !controller.signal.aborted
  const preferredSource = wallpaperSource.value
  // 不同来源分别记录位置，站点大图库的索引不会误传给只接受 0–7 的必应接口。
  const useLocal = forceLocal || preferredSource === 'local' || (rotate && preferredSource === 'bing' && wallpaperActualSource.value === 'local')
  let sources = preferredSource === 'builtin' ? [] : useLocal ? ['local'] : ['bing', 'local']
  if (!forceLocal && preferredSource === 'mixed') {
    const localFirst = rotate ? wallpaperActualSource.value === 'bing' : Math.random() < 0.5
    sources = localFirst ? ['local', 'bing'] : ['bing', 'local']
  }
  const nextIndex = rotate ? (wallpaperPositions.builtin.index + 1) % localWallpaperFallbacks.length : undefined
  const sourceIndex = source => {
    const position = wallpaperPositions[source]
    const total = source === 'bing' ? Math.min(position.total || 8, 8) : position.total
    if ((preferredSource === 'bing-random' || preferredSource === 'mixed') && source === 'bing') {
      if (total < 2) return 0
      const step = 1 + Math.floor(Math.random() * (total - 1))
      return (position.index + step) % total
    }
    return rotate && total ? (position.index + 1) % total : undefined
  }
  const activate = async (value, details, directFallback = false) => {
    const url = safeWallpaperUrl(value)
    if (attemptedUrls.has(url)) return false
    attemptedUrls.add(url)
    // 图片已解码才替换当前壁纸；加载失败时保留已经显示的背景。
    if (url !== wallpaperUrl.value) await preloadWallpaper(url)
    if (!isCurrent()) return false
    wallpaperRenderRequest.value = requestId
    wallpaperUrl.value = url
    wallpaperLoaded.value = true
    wallpaperIndex = Number.isInteger(details?.idx) && details.idx >= 0 ? details.idx : 0
    wallpaperTotal = Number.isInteger(details?.total) && details.total > 0 ? details.total : 0
    wallpaperActualSource.value = directFallback && preferredSource === 'builtin' ? 'builtin' : new URL(url).pathname.startsWith('/rele/') ? 'local' : 'bing'
    const position = wallpaperPositions[directFallback ? 'builtin' : wallpaperActualSource.value]
    position.index = wallpaperIndex
    position.total = wallpaperTotal
    wallpaperCopyright.value = typeof details?.copyright === 'string' ? details.copyright.slice(0, 500) : ''
    wallpaperNotice.value = directFallback ? (preferredSource === 'builtin' ? '' : 'local-fallback') : (preferredSource.startsWith('bing') && wallpaperActualSource.value === 'local' ? 'fallback' : '')
    return true
  }
  try {
    for (const source of sources) {
      if (!isCurrent()) return
      if (attemptedSources.has(source)) continue
      attemptedSources.add(source)
      try {
        const params = { source }
        const index = sourceIndex(source)
        if (index !== undefined) params.idx = index
        const res = await api.get('/wallpaper', { params, signal: controller.signal, timeout: 8000 })
        if (!isCurrent()) return
        if (await activate(res.data?.url, res.data)) return
      } catch {
        if (!isCurrent()) return
      }
    }
    // API 不可用不代表静态资源不可用；仅尝试随项目发布的这四张图片。
    const start = Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < localWallpaperFallbacks.length ? selectedIndex : nextIndex === undefined ? Math.floor(Math.random() * localWallpaperFallbacks.length) : nextIndex % localWallpaperFallbacks.length
    for (let offset = 0; offset < localWallpaperFallbacks.length; offset++) {
      if (!isCurrent()) return
      const idx = (start + offset) % localWallpaperFallbacks.length
      try {
        if (await activate(localWallpaperFallbacks[idx], { idx, total: localWallpaperFallbacks.length }, true)) return
      } catch {
        if (!isCurrent()) return
      }
    }
    if (isCurrent()) {
      wallpaperLoaded.value = true
      wallpaperNotice.value = wallpaperUrl.value ? 'retained' : 'unavailable'
    }
  } finally {
    if (wallpaperAbort === controller) { wallpaperAbort = null; wallpaperLoading.value = false }
  }
}

function isCurrentWallpaperEvent(event) {
  const target = event?.target
  return mounted.value && wallpaperEnabled.value && wallpaperRenderRequest.value === wallpaperRequest &&
    target && target === wallpaperImageRef.value &&
    (target.currentSrc || target.src) === wallpaperUrl.value
}

function onWallpaperLoad(event) {
  if (isCurrentWallpaperEvent(event)) wallpaperLoaded.value = true
}

function onWallpaperError(event) {
  if (!isCurrentWallpaperEvent(event)) return
  wallpaperAttemptedUrls.add(wallpaperUrl.value)
  wallpaperUrl.value = ''
  wallpaperLoaded.value = false
  getRandomWallpaper(false, true, true)
}

onMounted(async () => {
  mounted.value = true
  wallpaperInitializing = true
  applyTheme()
  updateViewport()
  systemTheme?.addEventListener?.('change', onSystemThemeChange)
  window.addEventListener('resize', scheduleViewport)
  window.addEventListener('orientationchange', scheduleViewport)
  window.visualViewport?.addEventListener('resize', scheduleViewport)
  window.visualViewport?.addEventListener('scroll', scheduleViewport, { passive: true })
  document.addEventListener('visibilitychange', onVisibilityChange)
  document.addEventListener('focusin', scheduleViewport)
  document.addEventListener('focusout', scheduleViewport)
  try { await restoreSession() } catch { /* 路由和登录表单保留重试入口。 */ }
  if (userStore.token) {
    await userStore.fetchUser()
    if (userStore.isLoggedIn) {
      await Promise.all([wallStore.fetchMyWalls(), settingsStore.loadSettings()])
    }
  }
  wallpaperInitializing = false
  if (mounted.value) scheduleWallpaper()
})
onBeforeUnmount(() => {
  mounted.value = false
  wallpaperRequest++
  cancelScheduledWallpaper()
  cancelWallpaperWork()
  systemTheme?.removeEventListener?.('change', onSystemThemeChange)
  window.removeEventListener('resize', scheduleViewport)
  window.removeEventListener('orientationchange', scheduleViewport)
  window.visualViewport?.removeEventListener('resize', scheduleViewport)
  window.visualViewport?.removeEventListener('scroll', scheduleViewport)
  document.removeEventListener('focusin', scheduleViewport)
  document.removeEventListener('focusout', scheduleViewport)
  document.removeEventListener('visibilitychange', onVisibilityChange)
  if (viewportFrame) window.cancelAnimationFrame(viewportFrame)
  for (const name of viewportProperties) document.documentElement.style.removeProperty(name)
  delete document.documentElement.dataset.keyboardOpen
  delete document.documentElement.dataset.appLayout
})
</script>

<template>
  <div class="app-container" :class="{ 'app-conversation': isConversationLayout }">
    <a class="skip-link" href="#main-content">跳到主要内容</a>

    <div v-if="wallpaperEnabled" class="bg-wallpaper" :class="{ loaded: wallpaperLoaded }">
      <img
        v-if="wallpaperUrl"
        :key="wallpaperRenderRequest"
        ref="wallpaperImageRef"
        :src="wallpaperUrl"
        @load="onWallpaperLoad"
        @error="onWallpaperError"
        alt=""
        class="wallpaper-img"
        decoding="async"
        fetchpriority="low"
      />
      <div class="wallpaper-overlay"></div>
    </div>

    <div class="bg-gradient"></div>

    <Navbar
      @change-wallpaper="changeWallpaper"
      @toggle-theme="toggleTheme"
      :theme="currentTheme"
      :theme-mode="themeMode"
      :theme-saving="themeSaving"
    />
    <main id="main-content" ref="mainRef" tabindex="-1" class="main-content" :class="{ 'main-wide': isWideLayout, 'main-conversation': isConversationLayout, 'main-settings': isSettingsLayout }">
      <p v-if="wallpaperEnabled && wallpaperNoticeMessage" class="wallpaper-notice" role="status" aria-live="polite" aria-atomic="true">{{ wallpaperNoticeMessage }}</p>
      <router-view v-slot="{ Component, route }">
        <!-- key 必须是 route.name 而不是 route.fullPath：
             放在 keep-alive 内部的组件一旦 key 变化就会被视为不同组件而强制重建，
             用 fullPath 会让带 query / 参数的同一页面（如 /post/1 -> /post/2）也重建，
             更致命的是 Home 等页面每次路径变化都重建，keep-alive 等于完全失效。 -->
        <!-- 认证与集中管理页独立于当前校园墙，避免身份初始化或跨墙刷新时销毁操作状态。 -->
        <component v-if="route.meta.guest || route.meta.independentWallScope" :is="Component" :key="route.name || route.path" />
        <keep-alive v-else :key="cacheScope" :include="['Home', 'Votes', 'Chat', 'Inbox']" :max="isLiteMode ? 2 : 5">
          <component :is="Component" :key="route.name || route.path" />
        </keep-alive>
      </router-view>
    </main>

    <Teleport to="body">
      <div v-if="showWallpaperPicker" class="wallpaper-picker-overlay" @click.self="showWallpaperPicker = false">
        <section ref="wallpaperPicker" tabindex="-1" class="wallpaper-picker" role="dialog" aria-modal="true" aria-labelledby="wallpaper-picker-title" aria-describedby="wallpaper-picker-description">
          <header class="wallpaper-picker-heading"><div><span class="wallpaper-picker-eyebrow">PERSONALIZE YOUR SPACE</span><h2 id="wallpaper-picker-title">换一片风景</h2></div><button type="button" class="wallpaper-close" aria-label="关闭壁纸选择" @click="showWallpaperPicker = false"><Icon name="close" :size="20" /></button></header>
          <p id="wallpaper-picker-description" class="wallpaper-picker-description">选择壁纸来源，或直接挑选下方的内置图片。选择方式仅保存在当前浏览器。</p>
          <div class="wallpaper-current-preview"><img v-if="wallpaperUrl" :src="wallpaperUrl" alt="当前使用的壁纸" decoding="async" /><div v-else class="wallpaper-preview-placeholder"><Icon name="image" :size="32" /><span>主题背景</span></div><span class="wallpaper-preview-label">{{ wallpaperModeLabel }}</span></div>
          <div class="wallpaper-mode-grid" role="group" aria-label="选择壁纸来源">
            <button v-for="mode in wallpaperModes" :key="mode.value" type="button" class="wallpaper-mode" :class="{ selected: wallpaperSource === mode.value }" :aria-pressed="wallpaperSource === mode.value" @click="selectWallpaperMode(mode.value)"><Icon :name="mode.icon" :size="19" /><span><strong>{{ mode.label }}</strong><small>{{ mode.description }}</small></span><Icon v-if="wallpaperSource === mode.value" class="wallpaper-mode-check" name="check" :size="16" /></button>
          </div>
          <div class="wallpaper-gallery-heading"><h3>内置精选</h3><span>无需壁纸服务即可使用</span></div>
          <div class="wallpaper-thumbnails" role="group" aria-label="选择内置壁纸">
            <button v-for="(image, index) in localWallpaperFallbacks" :key="image" type="button" :aria-label="'使用内置壁纸 ' + (index + 1)" :aria-pressed="wallpaperUrl.endsWith(image)" :class="{ selected: wallpaperUrl.endsWith(image) }" @click="selectWallpaperMode('builtin', index)"><img :src="image" :alt="'内置风景 ' + (index + 1)" loading="lazy" decoding="async" /><span>{{ String(index + 1).padStart(2, '0') }}</span></button>
          </div>
          <p v-if="wallpaperCopyright" class="wallpaper-credit">{{ wallpaperCopyright }}</p>
          <footer class="wallpaper-picker-footer"><p role="status" aria-live="polite">{{ wallpaperLoading ? '正在加载新壁纸…' : wallpaperNoticeMessage || (wallpaperUrl ? '已应用 · ' + ({ bing: '必应风景', local: '站点图库', builtin: '内置精选' }[wallpaperActualSource] || '壁纸') : '当前显示主题背景') }}</p><button type="button" class="btn btn-primary" :disabled="wallpaperLoading" @click="nextWallpaper"><Icon name="refresh" :size="16" />{{ wallpaperLoading ? '加载中' : '换一张' }}</button></footer>
        </section>
      </div>
    </Teleport>

    <CookieConsent />
    <ToastContainer />
    <BackToTop v-if="!isConversationLayout" />
    <PublishFab v-if="!isConversationLayout" />
  </div>
</template>

<style scoped>
.app-container {
  min-height: 100vh;
  min-height: 100dvh;
  position: relative;
}

/* Skip link：键盘用户按下 Tab 的第一个落点，可跳过顶栏直达正文 */
.skip-link {
  position: fixed;
  top: 12px;
  transform: translateY(-160%);
  left: 12px;
  z-index: 10001;
  padding: 10px 16px;
  background: var(--btn-fill);
  color: #fff;
  border-radius: var(--radius-md);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
  transition: transform 0.2s var(--ease);
}
.skip-link:focus {
  transform: translateY(0);
  color: #fff;
}

.bg-gradient {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  background: radial-gradient(ellipse at top left, var(--page-ambient), var(--bg-deep) 70%);
  z-index: -3;
}

/* 亮 / 暗背景均由公共 token 控制，避免 scoped body 选择器失效。 */

.bg-wallpaper {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  z-index: -2;
  opacity: 0;
  transition: opacity 1s ease;
}

.bg-wallpaper.loaded {
  opacity: 1;
}

.wallpaper-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: var(--wallpaper-image-filter);
  opacity: var(--wallpaper-image-opacity);
}

.wallpaper-overlay {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  /* 保留可辨认的原图，正文的对比度由卡片表面承担。 */
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--bg-deep) var(--wallpaper-overlay-top), transparent) 0%,
    color-mix(in srgb, var(--bg-deep) var(--wallpaper-overlay-bottom), transparent) 100%
  );
}

.wallpaper-notice {
  margin: 0 0 16px;
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-card-solid);
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.5;
}

.main-content {
  max-width: var(--container);
  margin: 0 auto;
  outline: none;
  width: 100%;
  min-width: 0;
  scroll-margin-top: var(--app-header-height);
  padding: calc(var(--app-header-height) + var(--page-top-gap)) max(var(--space-4), var(--safe-area-right)) max(var(--space-6), calc(88px + var(--safe-area-bottom))) max(var(--space-4), var(--safe-area-left));
}

/* 主页两侧栏保持等宽，侧栏合计宽度不变，正文阅读宽度保持稳定。 */
.main-wide {
  max-width: var(--container-wide);
}
.main-settings { max-width: var(--container-wide); }
.main-content.main-conversation {
  position: fixed;
  inset-inline: 0;
  top: var(--visual-viewport-offset-top);
  height: var(--visual-viewport-height);
  min-height: 0;
  max-width: var(--container-wide);
  padding-top: calc(var(--app-header-height) + var(--conversation-gap));
  padding-bottom: var(--conversation-gap);
  display: flex;
  flex-direction: column;
}
.main-conversation > * { min-height: 0; min-width: 0; flex: 1; }
.main-conversation > .wallpaper-notice { flex: 0 0 auto; }
.app-conversation :deep(.navbar) { top: var(--visual-viewport-offset-top); }
@media (max-width: 768px) {
  .main-content { padding-inline: max(12px, var(--safe-area-left)) max(12px, var(--safe-area-right)); padding-top: calc(var(--app-header-height) + var(--page-top-gap)); }
}
@media (max-width: 360px) {
  .main-content { padding-inline: max(8px, var(--safe-area-left)) max(8px, var(--safe-area-right)); }
}
.wallpaper-picker-overlay { position: fixed; inset: 0; z-index: var(--z-modal); display: flex; align-items: center; justify-content: center; padding: max(16px, var(--safe-area-top)) max(16px, var(--safe-area-right)) max(16px, var(--safe-area-bottom)) max(16px, var(--safe-area-left)); background: var(--overlay); }
.wallpaper-picker { width: 100%; max-width: 620px; max-height: calc(var(--visual-viewport-height, 100dvh) - 32px); padding: 24px; overflow-y: auto; overscroll-behavior: contain; border: 1px solid var(--border-strong); border-radius: var(--radius-xl); background: var(--surface-card-solid); color: var(--text-primary); box-shadow: var(--shadow-lg); }
.wallpaper-picker-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.wallpaper-picker-eyebrow { color: var(--text-muted); font-size: .5625rem; letter-spacing: .16em; }
.wallpaper-picker-heading h2 { margin: 5px 0 0; font-size: 1.5rem; font-weight: 600; letter-spacing: -.04em; }
.wallpaper-close { display: flex; align-items: center; justify-content: center; width: 44px; min-height: 44px; border: 1px solid var(--border); border-radius: var(--radius-md); background: transparent; color: var(--text-secondary); cursor: pointer; }
.wallpaper-close:hover { background: var(--bg-card-hover); }
.wallpaper-picker-description { margin: 12px 0 16px; color: var(--text-muted); font-size: .75rem; line-height: 1.7; }
.wallpaper-current-preview { position: relative; height: 140px; overflow: hidden; border: 1px solid var(--border); border-radius: var(--radius-md); background: radial-gradient(ellipse at top left, var(--page-ambient), var(--bg-deep)); }
.wallpaper-current-preview > img { width: 100%; height: 100%; object-fit: cover; }
.wallpaper-preview-placeholder { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; height: 100%; color: var(--text-muted); font-size: .75rem; }
.wallpaper-preview-label { position: absolute; bottom: 10px; left: 10px; padding: 4px 9px; border: 1px solid rgb(255 255 255 / 20%); border-radius: var(--radius-pill); background: rgb(0 0 0 / 68%); color: #fff; font-size: .6875rem; }
.wallpaper-mode-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 16px 0 20px; }
.wallpaper-mode { display: flex; align-items: flex-start; gap: 9px; min-height: 70px; padding: 12px; border: 1px solid var(--border); border-radius: var(--radius-md); background: transparent; color: var(--text-secondary); text-align: left; font: inherit; cursor: pointer; }
.wallpaper-mode:hover { background: var(--bg-card-hover); }
.wallpaper-mode.selected { border-color: var(--accent-line); background: var(--accent-soft); color: var(--text-link); }
.wallpaper-mode > .app-icon { flex-shrink: 0; }
.wallpaper-mode > span { flex: 1; min-width: 0; display: grid; gap: 4px; }
.wallpaper-mode strong { font-size: .8125rem; font-weight: 600; }
.wallpaper-mode small { font-size: .6875rem; color: var(--text-muted); line-height: 1.55; }
.wallpaper-mode-check { flex-shrink: 0; }
.wallpaper-gallery-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 9px; }
.wallpaper-gallery-heading h3 { margin: 0; font-size: .8125rem; font-weight: 600; }
.wallpaper-gallery-heading > span { color: var(--text-muted); font-size: .625rem; }
.wallpaper-thumbnails { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.wallpaper-thumbnails button { position: relative; height: 70px; padding: 0; overflow: hidden; border: 2px solid transparent; border-radius: var(--radius-sm); background: var(--surface-raised); cursor: pointer; }
.wallpaper-thumbnails button.selected { border-color: var(--text-link); }
.wallpaper-thumbnails img { width: 100%; height: 100%; object-fit: cover; }
.wallpaper-thumbnails span { position: absolute; bottom: 4px; left: 4px; padding: 2px 5px; border-radius: var(--radius-xs); background: rgb(0 0 0 / 65%); color: #fff; font-size: .5625rem; }
.wallpaper-credit { margin: 12px 0 0; color: var(--text-muted); font-size: .6875rem; line-height: 1.6; }
.wallpaper-picker-footer { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--border); }
.wallpaper-picker-footer p { margin: 0; color: var(--text-muted); font-size: .6875rem; line-height: 1.7; }
.wallpaper-picker-footer > button { flex-shrink: 0; }
@media (max-width: 480px) { .wallpaper-picker { padding: 18px; } .wallpaper-mode-grid { grid-template-columns: minmax(0, 1fr); gap: 6px; } .wallpaper-mode { min-height: 54px; padding: 9px 10px; } .wallpaper-mode > span { gap: 2px; } .wallpaper-current-preview { height: 112px; } .wallpaper-thumbnails { gap: 5px; } .wallpaper-thumbnails button { height: 58px; } .wallpaper-picker-footer { gap: 10px; } }
</style>
