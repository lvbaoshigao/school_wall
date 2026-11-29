<script setup>
import { useToast } from '../composables/useToast'
import Icon from './Icon.vue'

const { toasts, remove: removeToast, pause, resume } = useToast()
function resumeIfIdle(event, id) {
  if (event.currentTarget.contains(document.activeElement) || event.currentTarget.matches(':hover')) return
  resume(id)
}

// 提示类型对应的图标；颜色之外再给一个形状差异，色觉障碍下也能区分
const icons = { success: 'check-circle', error: 'x-circle', warning: 'alert-triangle', info: 'info' }
</script>

<template>
  <Teleport to="body">
    <!-- role="status" + aria-live="polite"：此前整块容器没有任何语义，
         屏幕阅读器完全感知不到「已收藏 / 发送失败」这类操作反馈。
         用 polite 而非 assertive，避免连续操作时把正在朗读的内容反复打断。 -->
    <div class="toast-container" role="status" aria-live="polite" aria-atomic="false" aria-relevant="additions">
      <TransitionGroup name="toast">
        <div
          v-for="t in toasts"
          :key="t.id"
          class="toast-item glass-strong"
          :class="'toast-' + t.type"
          @mouseenter="pause(t.id)"
          @mouseleave="resumeIfIdle($event, t.id)"
          @focusin="pause(t.id)"
          @focusout="resumeIfIdle($event, t.id)"
        >
          <span class="toast-symbol" aria-hidden="true">
            <Icon :name="icons[t.type] || 'info'" :size="20" />
          </span>
          <span class="toast-message">{{ t.message }}</span>
          <button type="button" class="toast-close" aria-label="关闭通知" @click="removeToast(t.id)"><Icon name="close" :size="16" /></button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-container {
  position: fixed;
  top: calc(var(--app-header-height) + 12px);
  left: 0;
  right: 0;
  z-index: var(--z-toast);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding-left: max(12px, var(--safe-area-left));
  padding-right: max(12px, var(--safe-area-right));
  pointer-events: none;
}

/* 复用全站玻璃反射、折光边缘和降级设置，只在表面做一次背景模糊。 */
.toast-item {
  --toast-tone: var(--text-link);
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  min-width: min(17rem, 100%);
  width: fit-content;
  max-width: min(28rem, 100%);
  padding: 8px 8px 8px 14px;
  background: var(--surface-card);
  background-image: var(--glass-reflection);
  background-clip: padding-box;
  color: var(--text-primary);
  border-color: var(--border);
  border-radius: 28px;
  font-size: 14px;
  -webkit-backdrop-filter: var(--glass-strong-filter);
  backdrop-filter: var(--glass-strong-filter);
  pointer-events: auto;
}

.toast-success { --toast-tone: var(--success); }
.toast-error { --toast-tone: var(--danger); }
.toast-warning { --toast-tone: var(--warning); }

.toast-symbol {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 34px;
  height: 34px;
  color: var(--toast-tone);
  background: color-mix(in srgb, currentColor 12%, transparent);
  border: 1px solid color-mix(in srgb, currentColor 18%, transparent);
  border-radius: 50%;
  box-shadow: inset 0 1px 0 var(--glass-sheen);
}

.toast-message {
  flex: 1;
  min-width: 0;
  max-height: min(12rem, calc(var(--visual-viewport-height) - var(--app-header-height) - 48px));
  overflow-y: auto;
  overflow-wrap: anywhere;
  scrollbar-width: thin;
  line-height: 1.5;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.toast-close {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 44px;
  height: 44px;
  border: none;
  border-radius: 50%;
  color: var(--text-secondary);
  background: transparent;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

/* 视觉上是小圆钮，保留 44px 的点击区域。 */
.toast-close::before {
  content: '';
  position: absolute;
  inset: 8px;
  border-radius: inherit;
  background: var(--bg-input);
  transition: background-color var(--motion-fast) ease;
}

.toast-close > * { position: relative; }
.toast-close:hover::before,
.toast-close:active::before { background: var(--bg-input-focus); }
.toast-close:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -3px; }

.toast-enter-active,
.toast-move {
  transition: transform 360ms cubic-bezier(0.22, 1, 0.36, 1), opacity var(--motion-panel) ease;
}
.toast-leave-active { transition: transform var(--motion-fast) ease, opacity var(--motion-fast) ease; }
.toast-enter-from { opacity: 0; transform: translateY(-12px) scale(0.96); }
.toast-leave-to { opacity: 0; transform: translateY(-8px) scale(0.98); }

@media (forced-colors: active) {
  .toast-item { background: Canvas; color: CanvasText; border-color: CanvasText; box-shadow: none; }
  .toast-symbol { color: CanvasText; background: transparent; border-color: CanvasText; box-shadow: none; }
  .toast-close { color: ButtonText; }
  .toast-close::before { background: ButtonFace; }
  .toast-close:focus-visible { outline-color: Highlight; }
}
</style>
