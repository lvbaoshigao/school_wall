<script setup>
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { useFocusTrap } from '../composables/useFocusTrap'
import Icon from './Icon.vue'

const props = defineProps({
  images: { type: Array, default: () => [] },
  /** 当前显示索引 */
  modelValue: { type: Number, default: 0 },
})

const emit = defineEmits(['update:modelValue', 'close'])
const visible = ref(false)
const currentIndex = ref(0)
const currentImage = computed(() => props.images[currentIndex.value])
const overlayRef = ref(null)
const viewportRef = ref(null)
const imageRef = ref(null)
const imageFailed = ref(false)
const imageLoaded = ref(false)
const imageVersion = ref(0)
const scale = ref(1)
const pan = ref({ x: 0, y: 0 })
const dragging = ref(false)
const helpId = useId()
const zoomPercent = computed(() => Math.round(scale.value * 100))
const imageStyle = computed(() => ({
  transform: `translate3d(${pan.value.x}px, ${pan.value.y}px, 0) scale(${scale.value})`,
}))
const MIN_SCALE = 1
const MAX_SCALE = 3
let gesture = null
let ignoreDoubleClickUntil = 0
useFocusTrap(visible, overlayRef, close)

watch(currentIndex, index => emit('update:modelValue', index))
watch([currentIndex, currentImage], resetImage, { flush: 'sync' })
watch(() => props.modelValue, index => {
  if (visible.value) currentIndex.value = normalizeIndex(index)
})
watch(() => props.images.length, length => {
  if (!visible.value) return
  if (!length) close()
  else currentIndex.value = normalizeIndex(currentIndex.value)
})

function normalizeIndex(index) {
  return Math.max(0, Math.min(Number.isFinite(index) ? Math.trunc(index) : 0, props.images.length - 1))
}

function cancelGesture() {
  const previous = gesture
  gesture = null
  dragging.value = false
  if (previous?.target.hasPointerCapture?.(previous.id)) previous.target.releasePointerCapture(previous.id)
}

function resetView() {
  cancelGesture()
  scale.value = MIN_SCALE
  pan.value = { x: 0, y: 0 }
  ignoreDoubleClickUntil = 0
}

function resetImage() {
  resetView()
  imageFailed.value = false
  imageLoaded.value = false
  imageVersion.value++
}

function open(index = props.modelValue) {
  if (!props.images.length) return
  currentIndex.value = normalizeIndex(index)
  resetImage()
  visible.value = true
}

function close() {
  if (!visible.value) return
  resetView()
  visible.value = false
  emit('close')
}

function prev() {
  if (currentIndex.value > 0) currentIndex.value--
}

function next() {
  if (currentIndex.value < props.images.length - 1) currentIndex.value++
}

function boundedPan(x, y) {
  const image = imageRef.value
  const viewport = viewportRef.value
  if (!image || !viewport) return { x: 0, y: 0 }
  const limitX = Math.max(0, (image.offsetWidth * scale.value - viewport.clientWidth) / 2)
  const limitY = Math.max(0, (image.offsetHeight * scale.value - viewport.clientHeight) / 2)
  return { x: Math.max(-limitX, Math.min(limitX, x)), y: Math.max(-limitY, Math.min(limitY, y)) }
}

function setZoom(value) {
  if (!imageLoaded.value || imageFailed.value) return
  cancelGesture()
  scale.value = Math.max(MIN_SCALE, Math.min(MAX_SCALE, value))
  pan.value = scale.value === MIN_SCALE ? { x: 0, y: 0 } : boundedPan(pan.value.x, pan.value.y)
}

function toggleZoom() {
  if (Date.now() < ignoreDoubleClickUntil) return
  setZoom(scale.value > MIN_SCALE ? MIN_SCALE : 2)
}

function onImageLoad(event) {
  if (event.target !== imageRef.value) return
  imageLoaded.value = true
  imageFailed.value = false
}

function onImageError(event) {
  if (event.target !== imageRef.value) return
  resetView()
  imageLoaded.value = false
  imageFailed.value = true
}

function retryImage() {
  resetImage()
  // 重建图片发起重试，不改写可能带签名的原始 URL；焦点留在弹窗内。
  viewportRef.value?.focus({ preventScroll: true })
}

function onPointerDown(event) {
  if (!event.isPrimary || gesture) {
    cancelGesture()
    return
  }
  if (event.button !== 0 || !imageLoaded.value || imageFailed.value) return
  if (scale.value === MIN_SCALE && event.pointerType !== 'touch') return
  gesture = {
    id: event.pointerId,
    target: event.currentTarget,
    x: event.clientX,
    y: event.clientY,
    panX: pan.value.x,
    panY: pan.value.y,
    startedAt: event.timeStamp,
    mode: scale.value > MIN_SCALE ? 'pan' : 'swipe',
    axis: null,
  }
  event.currentTarget.setPointerCapture(event.pointerId)
}

function onPointerMove(event) {
  if (!gesture || gesture.id !== event.pointerId) return
  const dx = event.clientX - gesture.x
  const dy = event.clientY - gesture.y
  if (gesture.mode === 'pan') {
    if (Math.hypot(dx, dy) < 4 && !dragging.value) return
    dragging.value = true
    pan.value = boundedPan(gesture.panX + dx, gesture.panY + dy)
    if (event.cancelable) event.preventDefault()
  } else {
    // 只接受方向明确的单指横滑；纵滑、斜滑及多指操作不切图。
    if (!gesture.axis && Math.max(Math.abs(dx), Math.abs(dy)) > 12) {
      gesture.axis = Math.abs(dx) > Math.abs(dy) * 1.4 ? 'x' : 'y'
    }
    if (gesture.axis === 'x' && event.cancelable) event.preventDefault()
  }
}

function onPointerUp(event) {
  if (!gesture || gesture.id !== event.pointerId) return
  const completed = gesture
  const wasDragging = dragging.value
  cancelGesture()
  if (wasDragging) ignoreDoubleClickUntil = Date.now() + 300
  if (completed.mode !== 'swipe' || completed.axis !== 'x') return
  const dx = event.clientX - completed.x
  const dy = event.clientY - completed.y
  const threshold = Math.max(48, Math.min(80, (viewportRef.value?.clientWidth || 320) * 0.15))
  if (event.timeStamp - completed.startedAt > 800 || Math.abs(dx) < threshold || Math.abs(dx) < Math.abs(dy) * 1.4) return
  if (dx < 0) next()
  else prev()
}

function onResize() {
  cancelGesture()
  pan.value = boundedPan(pan.value.x, pan.value.y)
}

function onKeydown(event) {
  if (!visible.value || event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
  if (event.target.closest?.('input, textarea, select, [contenteditable="true"]')) return
  if (!['ArrowLeft', 'ArrowRight', '+', '=', '-', '0'].includes(event.key)) return
  event.preventDefault()
  if (event.key === 'ArrowLeft') prev()
  else if (event.key === 'ArrowRight') next()
  else if (event.key === '0') setZoom(MIN_SCALE)
  else setZoom(scale.value + (event.key === '-' ? -0.5 : 0.5))
}

watch(visible, isOpen => {
  if (isOpen) window.addEventListener('resize', onResize)
  else window.removeEventListener('resize', onResize)
})
onBeforeUnmount(() => {
  cancelGesture()
  window.removeEventListener('resize', onResize)
})

defineExpose({ open, close })
</script>

<template>
  <Teleport to="body">
    <Transition name="lightbox">
      <div v-if="visible" ref="overlayRef" tabindex="-1" class="lightbox-overlay" role="dialog" aria-modal="true" aria-label="图片预览" :aria-describedby="helpId" @keydown="onKeydown" @click.self="close">
        <button class="lightbox-close" aria-label="关闭图片" @click="close"><Icon name="close" :size="20" /></button>

        <div class="lightbox-zoom" role="group" aria-label="图片缩放">
          <button aria-label="缩小图片" title="缩小（−）" :disabled="!imageLoaded || scale <= MIN_SCALE" @click="setZoom(scale - 0.5)">−</button>
          <button class="lightbox-reset" :aria-label="`重置缩放，当前 ${zoomPercent}%；快捷键 0`" title="重置缩放（0）" :disabled="!imageLoaded" @click="setZoom(MIN_SCALE)">{{ zoomPercent }}%</button>
          <button aria-label="放大图片" title="放大（+）" :disabled="!imageLoaded || scale >= MAX_SCALE" @click="setZoom(scale + 0.5)">+</button>
        </div>

        <button v-if="currentIndex > 0" class="lightbox-nav lightbox-prev" aria-label="上一张图片" @click.stop="prev">‹</button>

        <div
          ref="viewportRef"
          class="lightbox-content"
          :class="{ 'is-zoomed': scale > MIN_SCALE, 'is-dragging': dragging }"
          tabindex="-1"
          :aria-busy="!imageLoaded && !imageFailed"
          @dblclick.prevent="toggleZoom"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="cancelGesture"
          @lostpointercapture="cancelGesture"
        >
          <div v-if="imageFailed" class="lightbox-error">
            <p role="status">图片加载失败。</p>
            <button class="lightbox-retry" @click="retryImage">重新加载</button>
          </div>
          <template v-else>
            <p v-if="!imageLoaded" class="lightbox-loading" role="status">正在加载图片…</p>
            <img
              :key="imageVersion"
              ref="imageRef"
              :src="currentImage"
              :alt="`第 ${currentIndex + 1} 张图片，共 ${images.length} 张`"
              class="lightbox-img"
              :class="{ 'is-loaded': imageLoaded }"
              :style="imageStyle"
              draggable="false"
              decoding="async"
              @dragstart.prevent
              @load="onImageLoad"
              @error="onImageError"
            />
          </template>
        </div>

        <button v-if="currentIndex < images.length - 1" class="lightbox-nav lightbox-next" aria-label="下一张图片" @click.stop="next">›</button>

        <p :id="helpId" class="lightbox-help" :class="{ 'with-gallery': images.length > 1 }">+ / − 缩放，0 重置 · 双击缩放 · 放大后拖动<span v-if="images.length > 1"> · 原始比例下左右滑动切图</span></p>
        <div v-if="images.length > 1" class="lightbox-counter" aria-live="polite" aria-atomic="true">{{ currentIndex + 1 }} / {{ images.length }}</div>

        <div v-if="images.length > 1" class="lightbox-dots" role="group" aria-label="选择图片">
          <button
            v-for="(img, i) in images"
            :key="i"
            class="lightbox-dot"
            :class="{ active: i === currentIndex }"
            :aria-label="`查看第 ${i + 1} 张图片`"
            :aria-current="i === currentIndex ? 'true' : undefined"
            @click="currentIndex = i"
          />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.lightbox-overlay {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  background: rgba(0, 0, 0, 0.92);
  z-index: var(--z-modal);
  outline: none;
  display: flex;
  align-items: center;
  justify-content: center;
}

.lightbox-close {
  position: absolute;
  top: max(16px, env(safe-area-inset-top));
  right: max(16px, env(safe-area-inset-right));
  background: rgba(255, 255, 255, 0.1);
  border: none;
  color: #fff;
  font-size: 24px;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  transition: background 0.2s;
}

.lightbox-close:hover { background: rgba(255, 255, 255, 0.2); }

.lightbox-zoom {
  position: absolute;
  top: max(16px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  z-index: 10;
  display: flex;
  padding: 2px;
  border-radius: var(--radius-md);
  background: rgba(255, 255, 255, 0.1);
}
.lightbox-zoom button, .lightbox-retry {
  min-width: 44px;
  min-height: 44px;
  border: none;
  border-radius: var(--radius-xs);
  background: transparent;
  color: #fff;
  cursor: pointer;
  font-size: 22px;
  transition: background 0.2s;
}
.lightbox-zoom .lightbox-reset { min-width: 72px; font-size: 14px; font-variant-numeric: tabular-nums; }
.lightbox-zoom button:enabled:hover, .lightbox-retry:hover { background: rgba(255, 255, 255, 0.15); }
.lightbox-zoom button:disabled { opacity: 0.4; cursor: default; }

.lightbox-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  background: rgba(255, 255, 255, 0.08);
  border: none;
  color: #fff;
  font-size: 48px;
  width: 56px;
  height: 80px;
  cursor: pointer;
  z-index: 10;
  transition: background 0.2s;
  display: flex;
  align-items: center;
  justify-content: center;
}

.lightbox-nav:hover { background: rgba(255, 255, 255, 0.18); }
.lightbox-prev { left: 0; border-radius: 0 var(--radius-md) var(--radius-md) 0; }
.lightbox-next { right: 0; border-radius: var(--radius-md) 0 0 var(--radius-md); }

.lightbox-content {
  position: relative;
  width: 90vw;
  height: calc(100vh - 208px);
  height: calc(100dvh - 208px);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  touch-action: pan-y pinch-zoom;
  outline-offset: 4px;
}
.lightbox-content.is-zoomed { touch-action: none; cursor: grab; }
.lightbox-content.is-dragging { cursor: grabbing; }

.lightbox-img {
  display: block;
  flex-shrink: 0;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: var(--radius-xs);
  user-select: none;
  -webkit-user-drag: none;
  opacity: 0;
}
.lightbox-img.is-loaded { opacity: 1; animation: lightbox-image-in 0.18s ease; }
@keyframes lightbox-image-in { from { opacity: 0; } to { opacity: 1; } }

.lightbox-help {
  position: absolute;
  bottom: max(20px, env(safe-area-inset-bottom));
  margin: 0;
  padding: 0 16px;
  color: rgba(255, 255, 255, 0.65);
  font-size: 12px;
  line-height: 18px;
  text-align: center;
  pointer-events: none;
}
.lightbox-help.with-gallery { bottom: max(80px, env(safe-area-inset-bottom)); }
.lightbox-counter {
  position: absolute;
  bottom: 52px;
  left: 50%;
  transform: translateX(-50%);
  color: rgba(255, 255, 255, 0.7);
  font-size: 14px;
}

.lightbox-dots {
  position: absolute;
  bottom: max(8px, env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 0;
  max-width: 90vw;
  overflow-x: auto;
}
.lightbox-dot {
  flex-shrink: 0;
  width: 36px;
  height: 44px;
  border-radius: 0;
  border: none;
  background: radial-gradient(circle, rgba(255, 255, 255, 0.45) 4px, transparent 5px);
  cursor: pointer;
  padding: 0;
  transition: background 0.2s;
}
.lightbox-dot.active { background: radial-gradient(circle, #fff 4px, transparent 5px); }

.lightbox-error, .lightbox-loading { color: #fff; padding: 24px; text-align: center; }
.lightbox-loading { position: absolute; margin: 0; }
.lightbox-retry { padding: 0 16px; font-size: 14px; background: rgba(255, 255, 255, 0.1); }
.lightbox-overlay :focus-visible { outline: 2px solid #acd8c3; outline-offset: 2px; }
@media (max-width: 480px) {
  .lightbox-nav { width: 44px; height: 64px; font-size: 36px; }
  .lightbox-close { top: max(12px, env(safe-area-inset-top)); }
  .lightbox-zoom { top: max(12px, env(safe-area-inset-top)); left: 12px; transform: none; }
}

/* 仅为加载成功的图片淡入；平移不做插值，避免拖动滞后。 */
.lightbox-enter-active { transition: opacity 0.25s ease; }
.lightbox-leave-active { transition: opacity 0.2s ease; }
.lightbox-enter-from, .lightbox-leave-to { opacity: 0; }
:global(html[data-reduce-motion='on'] .lightbox-overlay),
:global(html[data-reduce-motion='on'] .lightbox-overlay *),
:global(html[data-performance='lite'] .lightbox-overlay),
:global(html[data-performance='lite'] .lightbox-overlay *) { transition: none; animation: none; }
@media (prefers-reduced-motion: reduce) {
  .lightbox-overlay, .lightbox-overlay * { transition: none; animation: none; }
}
</style>
