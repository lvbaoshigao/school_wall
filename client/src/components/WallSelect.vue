<script setup>
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useAttrs, useId, watch } from 'vue'
import { focusIfActive } from '../utils/focus.js'

// 保持焦点在触发器上，让弹窗的焦点约束和 aria-activedescendant 一起工作。
defineOptions({ inheritAttrs: false })
const props = defineProps({
  options: { type: Array, default: () => [] },
  modelValue: { type: [String, Number, Boolean, Array], default: null },
  multiple: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
  id: { type: String, default: undefined },
  placeholder: { type: String, default: '请选择' },
})
const emit = defineEmits(['update:modelValue', 'change'])
const attrs = useAttrs()
const instanceId = useId()
const controlId = computed(() => props.id || 'wall-select-' + instanceId)
const listId = 'wall-select-list-' + instanceId
const trigger = ref(null)
const menu = ref(null)
const portalTarget = shallowRef('body')
const open = ref(false)
const activeIndex = ref(-1)
const menuStyle = ref({ visibility: 'hidden' })
const selectedValues = computed(() => props.multiple && Array.isArray(props.modelValue) ? props.modelValue : [props.modelValue])
const selectedIndex = computed(() => props.options.findIndex(option => isSelected(option)))
const selectedLabel = computed(() => props.multiple
  ? props.options.filter(isSelected).map(option => option.label).join('、') || props.placeholder
  : props.options[selectedIndex.value]?.label ?? props.placeholder)
const enabledIndices = computed(() => props.options.flatMap((option, index) => option.disabled ? [] : [index]))
let frame = 0
let searchTimer
let searchText = ''
let resizeObserver

function optionId(index) { return listId + '-option-' + index }
function isSelected(option) { return selectedValues.value.some(value => Object.is(value, option.value)) }
function closeMenu() {
  open.value = false
  clearTimeout(searchTimer)
  searchText = ''
}
function scrollActiveIntoView() {
  const list = menu.value
  const option = list?.querySelector('[data-option-index="' + activeIndex.value + '"]')
  if (!option) return
  if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
  else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
    list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight
  }
}
function updatePosition() {
  if (!open.value || !trigger.value || !menu.value) return
  const rect = trigger.value.getBoundingClientRect()
  const viewport = window.visualViewport
  const leftEdge = viewport?.offsetLeft || 0
  const topEdge = viewport?.offsetTop || 0
  const viewportWidth = viewport?.width || document.documentElement.clientWidth
  const viewportHeight = viewport?.height || document.documentElement.clientHeight
  const rightEdge = leftEdge + viewportWidth
  const bottomEdge = topEdge + viewportHeight
  if (!trigger.value.getClientRects().length || rect.bottom < topEdge || rect.top > bottomEdge || rect.right < leftEdge || rect.left > rightEdge) {
    closeMenu()
    return
  }
  const margin = 8
  const gap = 6
  const width = Math.max(0, Math.min(Math.max(rect.width, 180), viewportWidth - margin * 2))
  const below = bottomEdge - rect.bottom - gap - margin
  const above = rect.top - topEdge - gap - margin
  // 先应用限宽再测高度，长标签换行后向上展开也不会超出视口。
  menu.value.style.width = width + 'px'
  const desiredHeight = Math.min(320, menu.value.scrollHeight + 2)
  const placeAbove = below < desiredHeight && above > below
  const maxHeight = Math.max(0, Math.min(320, viewportHeight - margin * 2, Math.max(48, placeAbove ? above : below)))
  const height = Math.min(desiredHeight, maxHeight)
  const top = Math.min(Math.max(topEdge + margin, placeAbove ? rect.top - gap - height : rect.bottom + gap), bottomEdge - margin - height)
  const left = Math.max(leftEdge + margin, Math.min(rect.left, rightEdge - margin - width))
  menuStyle.value = { left: left + 'px', top: top + 'px', width: width + 'px', maxHeight: maxHeight + 'px' }
}
function schedulePosition(event) {
  if (event?.target?.nodeType && menu.value?.contains(event.target)) return
  if (!frame) frame = window.requestAnimationFrame(() => { frame = 0; updatePosition(); nextTick(scrollActiveIntoView) })
}
function openMenu(edge) {
  if (props.disabled || !enabledIndices.value.length) return
  activeIndex.value = edge === 'first' ? enabledIndices.value[0]
    : edge === 'last' ? enabledIndices.value.at(-1)
    : enabledIndices.value.includes(selectedIndex.value) ? selectedIndex.value : enabledIndices.value[0]
  if (open.value) { nextTick(scrollActiveIntoView); return }
  portalTarget.value = trigger.value?.closest('dialog[open]') || 'body'
  menuStyle.value = { visibility: 'hidden' }
  open.value = true
  focusIfActive(trigger.value)
  nextTick(() => { updatePosition(); nextTick(scrollActiveIntoView) })
}
function toggleMenu() { if (open.value) closeMenu(); else openMenu() }
function choose(index) {
  const option = props.options[index]
  if (props.disabled || !option || option.disabled) return
  if (props.multiple) {
    const values = Array.isArray(props.modelValue) ? props.modelValue : []
    const next = isSelected(option) ? values.filter(value => !Object.is(value, option.value)) : [...values, option.value]
    emit('update:modelValue', next)
    emit('change', next)
  } else {
    closeMenu()
    if (!Object.is(option.value, props.modelValue)) {
      emit('update:modelValue', option.value)
      emit('change', option.value)
    }
  }
}
function moveActive(step) {
  const indices = enabledIndices.value
  const index = indices.indexOf(activeIndex.value)
  activeIndex.value = indices[Math.max(0, Math.min(indices.length - 1, index + step))] ?? -1
}
function searchOptions(character) {
  clearTimeout(searchTimer)
  searchText += character.toLocaleLowerCase()
  const repeated = [...searchText].every(letter => letter === searchText[0])
  const query = repeated ? character.toLocaleLowerCase() : searchText
  const indices = enabledIndices.value
  const start = indices.indexOf(activeIndex.value) + (query.length === 1 ? 1 : 0)
  for (let offset = 0; offset < indices.length; offset++) {
    const index = indices[(Math.max(0, start) + offset) % indices.length]
    if (String(props.options[index].label).trim().toLocaleLowerCase().startsWith(query)) {
      activeIndex.value = index
      break
    }
  }
  searchTimer = setTimeout(() => { searchText = '' }, 700)
}
function onKeydown(event) {
  if (props.disabled || event.isComposing) return
  if (event.key === 'Tab') { closeMenu(); return }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (event.altKey && event.key === 'ArrowUp') closeMenu()
    else if (!open.value) openMenu(event.key === 'ArrowUp' && selectedIndex.value < 0 ? 'last' : undefined)
    else moveActive(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    openMenu(event.key === 'Home' ? 'first' : 'last')
  } else if (event.key === 'PageDown' || event.key === 'PageUp') {
    event.preventDefault()
    if (!open.value) openMenu()
    else moveActive(event.key === 'PageDown' ? 10 : -10)
  } else if (event.key === 'Enter' || (event.key === ' ' && !searchText)) {
    event.preventDefault()
    if (open.value) choose(activeIndex.value)
    else openMenu()
  } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    if (!open.value) openMenu()
    searchOptions(event.key)
  }
}
function onOutside(event) {
  if (event.target?.nodeType && !trigger.value?.contains(event.target) && !menu.value?.contains(event.target)) closeMenu()
}
function onEscape(event) {
  if (event.key !== 'Escape' || event.isComposing || !open.value) return
  // 在 window 捕获阶段先收起菜单，防止父弹窗同时响应同一次 Escape。
  event.preventDefault()
  event.stopPropagation()
  closeMenu()
}
function removeListeners() {
  window.removeEventListener('pointerdown', onOutside, true)
  window.removeEventListener('focusin', onOutside, true)
  window.removeEventListener('keydown', onEscape, true)
  window.removeEventListener('resize', schedulePosition)
  window.removeEventListener('scroll', schedulePosition, true)
  window.removeEventListener('blur', closeMenu)
  window.visualViewport?.removeEventListener('resize', schedulePosition)
  window.visualViewport?.removeEventListener('scroll', schedulePosition)
  resizeObserver?.disconnect()
  resizeObserver = null
  if (frame) window.cancelAnimationFrame(frame)
  frame = 0
}
watch(open, value => {
  if (!value) { removeListeners(); return }
  window.addEventListener('pointerdown', onOutside, true)
  window.addEventListener('focusin', onOutside, true)
  window.addEventListener('keydown', onEscape, true)
  window.addEventListener('resize', schedulePosition)
  window.addEventListener('scroll', schedulePosition, true)
  window.addEventListener('blur', closeMenu)
  window.visualViewport?.addEventListener('resize', schedulePosition)
  window.visualViewport?.addEventListener('scroll', schedulePosition)
  if (window.ResizeObserver) {
    resizeObserver = new window.ResizeObserver(schedulePosition)
    resizeObserver.observe(trigger.value)
  }
}, { flush: 'sync' })
watch(activeIndex, () => { if (open.value) nextTick(scrollActiveIntoView) })
watch(() => props.disabled, value => { if (value) closeMenu() })
watch(() => props.modelValue, () => {
  if (open.value && !props.multiple && enabledIndices.value.includes(selectedIndex.value)) activeIndex.value = selectedIndex.value
})
watch(() => props.options, () => {
  if (!open.value) return
  if (!enabledIndices.value.length) closeMenu()
  else {
    if (!enabledIndices.value.includes(activeIndex.value)) activeIndex.value = enabledIndices.value[0]
    nextTick(() => { updatePosition(); nextTick(scrollActiveIntoView) })
  }
}, { deep: true })
onBeforeUnmount(() => { removeListeners(); clearTimeout(searchTimer) })
</script>

<template>
  <button
    v-bind="attrs"
    :id="controlId"
    ref="trigger"
    type="button"
    class="wall-select"
    :class="{ 'is-open': open }"
    role="combobox"
    aria-haspopup="listbox"
    :aria-expanded="open"
    :aria-controls="open ? listId : undefined"
    :aria-activedescendant="open && activeIndex >= 0 ? optionId(activeIndex) : undefined"
    :disabled="disabled"
    @click="toggleMenu"
    @keydown="onKeydown"
  >
    <span class="wall-select-label">{{ selectedLabel }}</span>
    <svg class="wall-select-caret" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    <Teleport :to="portalTarget">
      <div v-if="open" :id="listId" ref="menu" class="wall-select-menu" :style="menuStyle" role="listbox" :aria-multiselectable="multiple || undefined" :aria-labelledby="attrs['aria-labelledby'] || controlId" @mousedown.prevent @click.stop>
        <div
          v-for="(option, index) in options"
          :id="optionId(index)"
          :key="index"
          :data-option-index="index"
          class="wall-select-option"
          :class="{ 'is-active': activeIndex === index, 'is-selected': isSelected(option), 'is-disabled': option.disabled }"
          role="option"
          :aria-selected="isSelected(option)"
          :aria-disabled="option.disabled || undefined"
          @pointermove="!option.disabled && $event.pointerType !== 'touch' && (activeIndex = index)"
          @click="choose(index)"
        >
          <span>{{ option.label }}</span>
          <svg v-if="isSelected(option)" class="wall-select-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg>
        </div>
      </div>
    </Teleport>
  </button>
</template>

<style scoped>
.wall-select {
  display: inline-flex; align-items: center; justify-content: space-between; gap: 12px;
  min-width: 0; max-width: 100%; min-height: 44px; padding: 10px 12px;
  border: 1px solid var(--control-border); border-radius: var(--radius-sm);
  background: var(--bg-input); color: var(--text-primary);
  font-family: inherit; font-size: var(--font-sm); line-height: 1.5; text-align: start;
  cursor: pointer; vertical-align: middle;
  transition: background-color var(--motion-fast) var(--ease), border-color var(--motion-fast) var(--ease), box-shadow var(--motion-fast) var(--ease);
}
.wall-select:not(:disabled):hover { background: var(--bg-input-focus); }
.wall-select.is-open { background: var(--accent-soft); border-color: var(--accent-line); box-shadow: var(--glass-highlight); }
.wall-select:focus-visible { border-color: transparent; box-shadow: none; outline: 2px solid var(--focus-ring); outline-offset: 3px; }
.wall-select:disabled { opacity: 0.6; cursor: not-allowed; }
.wall-select-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wall-select-caret, .wall-select-check { flex-shrink: 0; }
.wall-select.is-open .wall-select-caret { transform: rotate(180deg); }
.wall-select-menu {
  position: fixed; z-index: calc(var(--z-modal) + 1); box-sizing: border-box;
  overflow-y: auto; overscroll-behavior: contain; padding: 4px;
  border: 1px solid var(--control-border); border-radius: var(--radius-md);
  background: var(--surface-raised); color: var(--text-primary); box-shadow: var(--shadow-lg);
  font-family: inherit; font-size: var(--font-sm); line-height: 1.5; text-align: start;
}
.wall-select-option {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  position: relative; min-height: 44px; padding: 8px 10px 8px 18px; border-radius: var(--radius-sm);
  cursor: pointer; overflow-wrap: anywhere;
}
.wall-select-option.is-selected { color: var(--text-link); font-weight: 600; }
.wall-select-option.is-selected::before { content: ''; position: absolute; left: 6px; top: 50%; width: 3px; height: 18px; border-radius: var(--radius-pill); background: currentColor; transform: translateY(-50%); }
.wall-select-option.is-active { background: var(--bg-input-focus); outline: 1px solid var(--border-strong); outline-offset: -1px; }
.wall-select-option.is-disabled { color: var(--text-muted); opacity: 0.6; cursor: not-allowed; }
@media (forced-colors: active) {
  .wall-select-option.is-active { outline: 2px solid Highlight; }
  .wall-select-option.is-selected { color: Highlight; }
  .wall-select:disabled, .wall-select-option.is-disabled { color: GrayText; opacity: 1; }
}
</style>
