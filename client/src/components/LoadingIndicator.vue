<script setup>
import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue'
import { INITIAL_LOADER_PATH, registerLoaderAnimation } from '../utils/loaderAnimation.js'

defineProps({
  size: { type: Number, default: 28 },
  label: { type: String, default: '正在加载' },
  decorative: { type: Boolean, default: false },
})

const shape = ref(null)
const initialPath = INITIAL_LOADER_PATH
let animation

onMounted(() => { animation = registerLoaderAnimation(shape.value) })
onActivated(() => { animation?.setActive(true) })
onDeactivated(() => { animation?.setActive(false) })
onBeforeUnmount(() => { animation?.dispose() })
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
