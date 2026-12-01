<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { NAV_ITEMS, useSettingsStore } from '../stores/settings'
import { useUserStore } from '../stores/user'
import { useWallStore } from '../stores/wall'
import { useFocusTrap } from '../composables/useFocusTrap'
import { useToast } from '../composables/useToast'
import Icon from './Icon.vue'

const props = defineProps({
  open: { type: Boolean, default: false },
  theme: { type: String, default: 'dark' },
  themeMode: { type: String, default: 'system' },
  themeSaving: { type: Boolean, default: false },
  canOpenAdmin: { type: Boolean, default: false },
  canManageWalls: { type: Boolean, default: false },
})
const emit = defineEmits(['update:open', 'opening', 'toggle-theme'])
const router = useRouter()
const userStore = useUserStore()
const wallStore = useWallStore()
const settingsStore = useSettingsStore()
const toast = useToast()
const panelRef = ref(null)
const searchRef = ref(null)
const resultsRef = ref(null)
const query = ref('')
const selectedId = ref('')
const panelOpen = computed(() => props.open && userStore.isLoggedIn)
let composing = false

function closePanel() { emit('update:open', false) }
useFocusTrap(panelOpen, panelRef, closePanel)

const aliases = {
  home: 'home feed zhuye dongtai', publish: 'publish create fabu fatie chuangzuo',
  search: 'search sousuo', votes: 'vote poll toupiao', chat: 'chat messages liaotian sixin',
  inbox: 'inbox notifications xiaoxi tongzhi', treehole: 'tree hole shudong',
  bookmarks: 'bookmarks saved favorites shoucang', help: 'help support qiuzhu',
}
const publishDetails = {
  '/post/create': { label: '发布帖子', description: '分享校园生活，写下新鲜事', icon: 'edit', keywords: '发帖 帖子 post' },
  '/confession/write': { label: '写表白', description: '把心意写成一封信', icon: 'heart', keywords: '发布 表白 confession biaobai' },
  '/vote/create': { label: '发起投票', description: '收集想法，让大家一起选择', icon: 'chart', keywords: '发布 投票 poll vote' },
}

// 顶栏的显示偏好不等同于权限；被收起的页面（例如收藏）仍可在这里找到。
const actions = computed(() => {
  if (!userStore.isLoggedIn) return []
  const items = []
  for (const item of NAV_ITEMS) {
    if (item.requireTreeHole && !wallStore.canHere('wall.tree_hole')) continue
    for (const child of item.children || [item]) {
      if (router.resolve(child.path).meta.wall && !wallStore.currentWall) continue
      const detail = publishDetails[child.path]
      items.push({
        id: item.key + '-' + (child.path.replaceAll('/', '-') || 'home'),
        path: child.path,
        label: detail?.label || (item.key === 'search' ? '搜索帖子' : item.key === 'home' ? '校园动态' : child.label),
        description: detail?.description || item.desc,
        icon: detail?.icon || item.icon,
        keywords: [item.label, aliases[item.key], detail?.keywords].filter(Boolean).join(' '),
        group: item.key === 'publish' || item.key === 'help' ? '发布与求助' : '页面导航',
      })
    }
  }
  items.push(
    { id: 'profile', label: '个人主页', description: '查看资料与我的发布', icon: 'user', path: '/profile', keywords: 'profile account geren zhuye', group: '账号与工具' },
    { id: 'statistics', label: '统计信息', description: '看看自己的校园足迹', icon: 'chart', path: '/statistics', keywords: 'statistics stats tongji', group: '账号与工具' },
    { id: 'settings', label: '设置', description: '外观、阅读、消息与隐私偏好', icon: 'settings', path: '/settings', keywords: 'settings preferences appearance shezhi 主题', group: '账号与工具' },
    { id: 'walls', label: '加入 / 申请建墙', description: '发现并加入其他校园墙', icon: 'school', path: '/walls', keywords: 'wall campus school xiaoyuan 加入校园墙', group: '账号与工具' },
    { id: 'bug-report', label: '问题反馈', description: '反馈使用中遇到的问题', icon: 'help', path: '/bug-report', keywords: 'bug feedback help fankui', group: '账号与工具' },
  )
  if (props.canManageWalls) items.push({ id: 'wall-management', label: '集中管理校园墙', description: '进入有权限的校园墙管理页面', icon: 'school', path: '/walls/manage', keywords: 'manage wall guanli', group: '账号与工具' })
  if (props.canOpenAdmin) items.push({ id: 'admin', label: '管理后台', description: '打开当前账号可用的管理功能', icon: 'shield', path: '/admin', keywords: 'admin manage guanli', group: '账号与工具' })
  if (settingsStore.tools.theme) items.push({
    id: 'theme', label: props.theme === 'dark' ? '切换亮色主题' : '切换暗色主题',
    description: props.themeSaving ? '正在保存主题，请稍候' : props.themeMode === 'system' ? '当前跟随系统，切换为手动主题' : '调整界面的明暗外观',
    icon: props.theme === 'dark' ? 'sun' : 'moon', keywords: 'theme appearance light dark zhuti 主题 明暗 外观',
    disabled: props.themeSaving, group: '账号与工具',
  })
  return items
})

function normalize(value) { return value.normalize('NFKC').toLowerCase().trim() }
const filteredActions = computed(() => {
  const terms = normalize(query.value).split(/\s+/).filter(Boolean)
  return actions.value.filter(action => {
    const text = normalize([action.label, action.description, action.keywords, action.group].join(' '))
    return terms.every(term => text.includes(term))
  })
})
const groups = computed(() => ['页面导航', '发布与求助', '账号与工具'].map(label => ({
  label, items: filteredActions.value.filter(action => action.group === label),
})).filter(group => group.items.length))
const enabledActions = computed(() => groups.value.flatMap(group => group.items).filter(action => !action.disabled))
const activeDescendant = computed(() => selectedId.value ? 'quick-action-' + selectedId.value : undefined)

watch(enabledActions, items => {
  selectedId.value = items[0]?.id || ''
  nextTick(() => { if (resultsRef.value) resultsRef.value.scrollTop = 0 })
}, { flush: 'sync', immediate: true })
watch(panelOpen, open => {
  if (open) { query.value = ''; selectedId.value = enabledActions.value[0]?.id || '' }
  else composing = false
})
watch(() => router.currentRoute.value.fullPath, closePanel)
watch(() => [userStore.sessionRevision, userStore.user?.id, wallStore.currentWallId], closePanel)

function visibleElement(element) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
  const style = window.getComputedStyle(element)
  return element.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden'
}
function anotherModalOpen() {
  return Array.from(document.querySelectorAll('[aria-modal="true"], dialog[open]'))
    .some(element => element !== panelRef.value && visibleElement(element))
}
function openPanel(trigger) {
  if (!userStore.isLoggedIn || panelOpen.value || anotherModalOpen()) return
  // Safari 的鼠标按钮点击不一定移入焦点，显式记录稳定的触发按钮供陷阱恢复。
  trigger?.focus?.({ preventScroll: true })
  emit('opening')
  emit('update:open', true)
}
defineExpose({ open: openPanel })

function editableTarget(event) {
  const targets = [...event.composedPath(), document.activeElement]
  return targets.some(element => element?.nodeType === 1 && (
    element.isContentEditable || element.closest('input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"]')
  ))
}
function onGlobalKeydown(event) {
  // 冒泡到 window 后才处理：已有组件可以通过 preventDefault / stopPropagation 保留自己的快捷键。
  if (event.defaultPrevented || event.repeat || event.isComposing || composing || event.keyCode === 229 ||
      event.key.toLowerCase() !== 'k' || event.ctrlKey === event.metaKey || event.altKey || event.shiftKey ||
      panelOpen.value || editableTarget(event)) return
  if (!userStore.isLoggedIn || anotherModalOpen()) return
  event.preventDefault()
  openPanel()
}
function onCompositionStart() { composing = true }
function onCompositionEnd() { composing = false }
function protectComposition(event) {
  // 共享陷阱在 document 捕获 Esc/Tab；输入法的候选操作应先交还浏览器。
  if (panelOpen.value && (composing || event.isComposing || event.keyCode === 229) &&
      (event.key === 'Escape' || event.key === 'Tab')) event.stopPropagation()
}
onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('keydown', protectComposition, true)
  document.addEventListener('compositionstart', onCompositionStart, true)
  document.addEventListener('compositionend', onCompositionEnd, true)
})
onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('keydown', protectComposition, true)
  document.removeEventListener('compositionstart', onCompositionStart, true)
  document.removeEventListener('compositionend', onCompositionEnd, true)
})

async function selectNext(direction) {
  const items = enabledActions.value
  if (!items.length) return
  const index = items.findIndex(action => action.id === selectedId.value)
  const nextIndex = index < 0 ? direction > 0 ? 0 : items.length - 1 : (index + direction + items.length) % items.length
  selectedId.value = items[nextIndex].id
  await nextTick()
  // 只滚动结果容器，不让页面或弹层跟着 scrollIntoView 跳动。
  const row = document.getElementById(activeDescendant.value)
  const results = resultsRef.value
  if (!row || !results) return
  const box = results.getBoundingClientRect()
  const itemBox = row.getBoundingClientRect()
  if (itemBox.top < box.top) results.scrollTop -= box.top - itemBox.top
  else if (itemBox.bottom > box.bottom) results.scrollTop += itemBox.bottom - box.bottom
}
function onSearchKeydown(event) {
  if (event.defaultPrevented || event.isComposing || composing || event.keyCode === 229 ||
      event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    selectNext(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'Enter' && !event.repeat) {
    event.preventDefault()
    activate(selectedId.value)
  }
}
async function activate(id) {
  const action = actions.value.find(item => item.id === id)
  if (!panelOpen.value || !action || action.disabled) return
  closePanel()
  await nextTick() // 先恢复触发焦点与滚动锁，再导航或发送主题事件。
  if (!actions.value.some(item => item.id === id && !item.disabled)) return
  if (id === 'theme') emit('toggle-theme')
  else {
    try { await router.push(action.path) } catch { toast.error('页面暂时无法打开，请稍后重试') }
  }
}
function clearSearch() {
  query.value = ''
  searchRef.value?.focus({ preventScroll: true })
}
function disableLeavingPanel(element) { element.setAttribute('inert', '') }
</script>

<template>
  <Teleport to="body">
    <Transition name="quick-actions" @before-leave="disableLeavingPanel">
      <div v-if="panelOpen" class="quick-overlay" @click.self="closePanel">
        <section id="quick-actions-dialog" ref="panelRef" class="quick-panel glass-strong" role="dialog" aria-modal="true" aria-labelledby="quick-actions-title" aria-describedby="quick-actions-help" tabindex="-1">
          <header class="quick-header">
            <div class="quick-heading">
              <span class="quick-eyebrow">一步直达</span>
              <h2 id="quick-actions-title">快捷操作</h2>
            </div>
            <span class="quick-context" :title="wallStore.currentWall?.name || '全站导航'">{{ wallStore.currentWall?.name || '全站导航' }}</span>
            <button class="quick-close" type="button" aria-label="关闭快捷操作" title="关闭（Esc）" @click="closePanel"><Icon name="close" :size="19" /></button>
          </header>
          <label class="quick-search">
            <Icon name="search" :size="20" />
            <span class="sr-only">搜索页面或操作</span>
            <input ref="searchRef" v-model="query" data-focus-initial type="text" role="combobox" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="80" placeholder="搜索页面或操作，例如：收藏" aria-autocomplete="list" aria-expanded="true" aria-controls="quick-actions-results" :aria-activedescendant="activeDescendant" aria-describedby="quick-actions-help quick-actions-status" @keydown="onSearchKeydown" />
          </label>
          <div class="quick-results-wrap">
            <div id="quick-actions-results" ref="resultsRef" class="quick-results" role="listbox" aria-label="可用的页面与操作">
              <div v-for="group in groups" :key="group.label" class="quick-group" role="group" :aria-label="group.label">
                <div class="quick-group-label" aria-hidden="true">{{ group.label }}</div>
                <div v-for="action in group.items" :id="'quick-action-' + action.id" :key="action.id" class="quick-action" :class="{ 'quick-action-selected': selectedId === action.id, 'quick-action-disabled': action.disabled }" role="option" :aria-selected="selectedId === action.id" :aria-disabled="action.disabled || undefined" @pointermove="!action.disabled && (selectedId = action.id)" @mousedown.prevent @click="activate(action.id)">
                  <span class="quick-action-icon"><Icon :name="action.icon" :size="19" /></span>
                  <span class="quick-action-copy"><span class="quick-action-label">{{ action.label }}</span><span class="quick-action-description">{{ action.description }}</span></span>
                  <span v-if="action.disabled" class="quick-action-note">保存中</span>
                  <span v-else-if="action.path === router.currentRoute.value.path" class="quick-action-note">当前</span>
                  <Icon v-else class="quick-action-arrow" name="arrow-right" :size="17" />
                </div>
              </div>
            </div>
            <div v-if="!filteredActions.length" class="quick-empty">
              <span class="quick-empty-icon"><Icon name="search" :size="28" /></span>
              <strong>没有找到「{{ query.trim() }}」</strong>
              <p>试试“发帖”“收藏”或“设置”，也可以换个关键词。</p>
              <button type="button" class="btn btn-secondary btn-sm" @click="clearSearch">清空搜索</button>
            </div>
          </div>
          <footer class="quick-footer">
            <p id="quick-actions-help"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span></p>
            <span class="quick-count" aria-hidden="true">{{ filteredActions.length }} 项</span>
          </footer>
          <p id="quick-actions-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ filteredActions.length ? '找到 ' + filteredActions.length + ' 项快捷操作' : '没有匹配的操作，请换个关键词' }}</p>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.quick-overlay {
  position: fixed;
  top: var(--visual-viewport-offset-top, 0px);
  inset-inline: 0;
  height: var(--visual-viewport-height, 100dvh);
  z-index: var(--z-modal);
  display: flex;
  justify-content: center;
  align-items: flex-start;
  padding: max(16px, min(12dvh, 96px), var(--safe-area-top)) max(16px, var(--safe-area-right)) max(16px, var(--safe-area-bottom)) max(16px, var(--safe-area-left));
  background: var(--overlay);
  overscroll-behavior: contain;
}
.quick-panel {
  width: min(100%, 600px);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  border-radius: var(--radius-xl);
  color: var(--text-primary);
}
.quick-header { display: flex; align-items: center; gap: var(--space-3); padding: var(--space-4) var(--space-4) var(--space-3) var(--space-5); }
.quick-heading { flex: 1; min-width: 0; }
.quick-eyebrow { display: block; color: var(--text-muted); font-size: var(--font-xs); margin-bottom: var(--space-1); }
.quick-heading h2 { margin: 0; font-size: var(--font-xl); line-height: var(--leading-tight); }
.quick-context { max-width: 36%; padding: var(--space-1) var(--space-2); border: 1px solid var(--border); border-radius: var(--radius-pill); color: var(--text-secondary); font-size: var(--font-xs); white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.quick-close { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 44px; height: 44px; border: 1px solid transparent; border-radius: var(--radius-sm); background: transparent; color: var(--text-secondary); cursor: pointer; }
.quick-close:hover { color: var(--text-primary); background: var(--bg-card-hover); }
.quick-search { display: flex; align-items: center; flex-shrink: 0; gap: var(--space-3); min-height: 52px; margin: 0 var(--space-4) var(--space-3); padding: 0 var(--space-3); border: 1px solid var(--control-border); border-radius: var(--radius-md); background: var(--bg-input); color: var(--text-link); }
.quick-search:focus-within { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.quick-search input { width: 100%; min-width: 0; min-height: 50px; padding: 0; background: transparent; border: 0; outline: none; box-shadow: none; color: var(--text-primary); font: inherit; font-size: max(16px, var(--font-base)); }
.quick-search input::placeholder { color: var(--text-muted); }
.quick-results-wrap { display: flex; flex-direction: column; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.quick-results { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 var(--space-2) var(--space-2); scroll-behavior: auto; }
.quick-group + .quick-group { margin-top: var(--space-2); }
.quick-group-label { padding: var(--space-2) var(--space-3); color: var(--text-muted); font-size: var(--font-xs); font-weight: 600; }
.quick-action { display: flex; align-items: center; gap: var(--space-3); min-height: 64px; padding: var(--space-2) var(--space-3); border: 1px solid transparent; border-radius: var(--radius-md); cursor: pointer; }
.quick-action-selected { background: var(--accent-soft); border-color: var(--accent-line); }
.quick-action-icon { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 36px; height: 36px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg-card); color: var(--text-secondary); }
.quick-action-selected .quick-action-icon { color: var(--text-link); border-color: var(--accent-line); }
.quick-action-copy { display: flex; flex-direction: column; gap: var(--space-1); flex: 1; min-width: 0; overflow-wrap: anywhere; }
.quick-action-label { font-size: var(--font-base); font-weight: 600; line-height: var(--leading-tight); }
.quick-action-description { color: var(--text-muted); font-size: var(--font-sm); line-height: var(--leading-tight); }
.quick-action-arrow { flex-shrink: 0; color: var(--text-link); visibility: hidden; }
.quick-action-selected .quick-action-arrow { visibility: visible; }
.quick-action-note { flex-shrink: 0; font-size: var(--font-xs); color: var(--text-muted); }
.quick-action-disabled { cursor: default; }
.quick-empty { display: flex; align-items: center; flex-direction: column; gap: var(--space-3); padding: var(--space-5) var(--space-4) var(--space-6); text-align: center; overflow-wrap: anywhere; }
.quick-empty-icon { display: inline-flex; padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--bg-card); color: var(--text-muted); }
.quick-empty strong { max-width: 100%; font-size: var(--font-md); }
.quick-empty p { color: var(--text-muted); font-size: var(--font-sm); margin: 0; }
.quick-footer { display: flex; align-items: center; justify-content: space-between; flex-shrink: 0; gap: var(--space-3); padding: var(--space-3) var(--space-5); border-top: 1px solid var(--border); color: var(--text-muted); font-size: var(--font-xs); }
.quick-footer p { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-4); margin: 0; }
.quick-footer p > span { display: inline-flex; align-items: center; gap: var(--space-1); }
.quick-footer kbd { display: inline-flex; align-items: center; justify-content: center; min-width: 22px; min-height: 22px; padding: 0 var(--space-1); border: 1px solid var(--border-strong); border-radius: var(--radius-xs); background: var(--bg-card); color: var(--text-secondary); font-family: inherit; }
.quick-count { flex-shrink: 0; }
.quick-panel button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.quick-actions-enter-active, .quick-actions-leave-active { transition: opacity var(--motion-fast) var(--ease); }
.quick-actions-enter-active .quick-panel, .quick-actions-leave-active .quick-panel { transition: transform var(--motion-fast) var(--ease); }
.quick-actions-enter-from, .quick-actions-leave-to { opacity: 0; }
.quick-actions-enter-from .quick-panel, .quick-actions-leave-to .quick-panel { transform: translateY(-8px); }
html[data-reduce-motion='on'] .quick-overlay,
html[data-reduce-motion='on'] .quick-panel,
html[data-performance='lite'] .quick-overlay,
html[data-performance='lite'] .quick-panel { transition: none; transform: none; }
html[data-performance='lite'] .quick-panel { -webkit-backdrop-filter: none; backdrop-filter: none; }
html[data-high-contrast='on'] .quick-panel { border: 2px solid var(--text-primary); box-shadow: none; }
@media (prefers-reduced-motion: reduce) {
  .quick-overlay, .quick-panel { transition: none; transform: none; }
}
@media (forced-colors: active) {
  .quick-action-selected { outline: 2px solid Highlight; outline-offset: -2px; }
}
@media (max-width: 600px) {
  .quick-overlay { padding-top: max(12px, var(--safe-area-top)); padding-inline: max(8px, var(--safe-area-left)) max(8px, var(--safe-area-right)); padding-bottom: max(12px, var(--safe-area-bottom)); }
  .quick-header { padding-left: var(--space-4); }
  .quick-context { max-width: 30%; }
  .quick-footer { padding-inline: var(--space-4); }
  .quick-footer p { gap: var(--space-2); }
}
@media (max-height: 480px) {
  .quick-overlay { padding-top: max(8px, var(--safe-area-top)); padding-bottom: max(8px, var(--safe-area-bottom)); }
  .quick-header { padding-block: var(--space-2); }
  .quick-eyebrow { display: none; }
}
</style>
