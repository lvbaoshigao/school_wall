<script setup>
import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue'
import { polygonLoaderPath } from '../utils/polygonLoader.js'

defineProps({
  size: { type: Number, default: 28 },
  label: { type: String, default: '正在加载' },
  decorative: { type: Boolean, default: false },
})

const shape = ref(null)
const initialPath = polygonLoaderPath(0)
let frame = 0
let startedAt = 0
let active = false
let motionPreference
let preferenceObserver

function stop() {
  cancelAnimationFrame(frame)
  frame = 0
}

function tick(now) {
  if (!active || !shape.value) return
  shape.value.setAttribute('d', polygonLoaderPath(now - startedAt))
  frame = requestAnimationFrame(tick)
}

function updateAnimation() {
  stop()
  if (!active) return
  const reduceMotion = motionPreference?.matches || document.documentElement.dataset.reduceMotion === 'on'
  if (reduceMotion) {
    shape.value?.setAttribute('d', initialPath)
    return
  }
  if (document.hidden) return
  startedAt = performance.now()
  frame = requestAnimationFrame(tick)
}

onMounted(() => {
  active = true
  motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)')
  motionPreference.addEventListener('change', updateAnimation)
  preferenceObserver = new MutationObserver(updateAnimation)
  preferenceObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-reduce-motion'] })
  document.addEventListener('visibilitychange', updateAnimation)
  updateAnimation()
})
onActivated(() => { active = true; updateAnimation() })
onDeactivated(() => { active = false; stop() })
onBeforeUnmount(() => {
  active = false
  stop()
  motionPreference?.removeEventListener('change', updateAnimation)
  preferenceObserver?.disconnect()
  document.removeEventListener('visibilitychange', updateAnimation)
})
</script>

<template>
  <svg class="loading-indicator" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"
       :width="size" :height="size" :style="{ width: size + 'px', height: size + 'px' }"
       :role="decorative ? undefined : 'status'" :aria-label="decorative ? undefined : label"
       :aria-hidden="decorative ? 'true' : undefined" focusable="false">
    <g transform="translate(400 400)">
      <path ref="shape" :d="initialPath" fill="currentColor" stroke="currentColor"
            stroke-width="104" stroke-linejoin="round" stroke-linecap="round" />
    </g>
  </svg>
</template>

<style scoped>
.loading-indicator { display: inline-block; flex: 0 0 auto; vertical-align: middle; overflow: visible; }
</style>
