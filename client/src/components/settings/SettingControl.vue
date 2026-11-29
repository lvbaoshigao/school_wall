<script setup>
import LoadingIndicator from '../LoadingIndicator.vue'
import { computed, ref, watch } from 'vue'
import WallSelect from '../WallSelect.vue'
import { ACCENTS, normalizeAccent, resolveAccent } from '../../utils/accent'
const props = defineProps({
  setting: { type: Object, required: true },
  value: { default: undefined },
  disabled: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  disabledReason: { type: String, default: '' },
})
const emit = defineEmits(['change', 'action'])
const accentDraft = ref(resolveAccent(props.value).source)
const accentError = ref('')
const accentChoice = computed(() => ACCENTS.some(accent => accent.key === props.value) ? props.value : 'custom')
const showCustom = ref(accentChoice.value === 'custom')
const accentOptions = [...ACCENTS.map(accent => ({ value: accent.key, label: accent.label })), { value: 'custom', label: '自定义颜色' }]
const draftColor = computed(() => {
  const normalized = normalizeAccent(accentDraft.value)
  return normalized?.startsWith('#') ? normalized : null
})
const pickerColor = computed(() => draftColor.value || resolveAccent(props.value).source)
const customChanged = computed(() => !!draftColor.value && draftColor.value !== props.value)
watch(() => props.value, value => {
  if (props.setting.type !== 'accent') return
  accentDraft.value = resolveAccent(value).source
  showCustom.value = !ACCENTS.some(accent => accent.key === value)
  accentError.value = ''
})
function changeBoolean(event) {
  const value = event.target.checked
  event.target.checked = !!props.value
  emit('change', value)
}
function chooseAccent(value) {
  showCustom.value = value === 'custom'
  accentError.value = ''
  if (showCustom.value) accentDraft.value = resolveAccent(props.value).source
  else if (value !== props.value) emit('change', value)
}
function editAccent(event) {
  accentDraft.value = event.target.value
  accentError.value = ''
}
function applyAccent() {
  if (props.disabled || props.busy) return
  if (!draftColor.value) { accentError.value = '请输入 #RGB 或 #RRGGBB 格式的 HEX 颜色；当前颜色保持不变。'; return }
  accentDraft.value = draftColor.value
  if (customChanged.value) emit('change', draftColor.value)
}
function pickAccent(event) {
  accentDraft.value = event.target.value
  accentError.value = ''
  applyAccent()
}
</script>

<template>
  <div class="setting-control" :class="{ 'setting-disabled': disabled, 'setting-wide': setting.type === 'accent', 'setting-choice': setting.type === 'enum' }" :aria-busy="busy">
    <div class="setting-copy">
      <label v-if="setting.type !== 'action'" class="setting-name" :for="'setting-' + setting.key">{{ setting.label }}</label>
      <h3 v-else class="setting-name">{{ setting.label }}</h3>
      <p :id="'setting-' + setting.key + '-help'" class="setting-description">{{ setting.description }}<span v-if="disabledReason" class="disabled-reason">{{ disabledReason }}</span></p>
    </div>
    <div class="setting-input">
      <label v-if="setting.type === 'bool'" class="switch-target" :for="'setting-' + setting.key">
        <input :id="'setting-' + setting.key" class="setting-switch" type="checkbox" :checked="!!value" :disabled="disabled || busy" :aria-describedby="'setting-' + setting.key + '-help'" @change="changeBoolean" />
        <span class="switch-state" aria-hidden="true">{{ value ? '开启' : '关闭' }}</span>
      </label>
      <WallSelect v-else-if="setting.type === 'enum'" :id="'setting-' + setting.key" class="setting-choice-input" :model-value="value" :options="setting.options" :disabled="disabled || busy" :aria-describedby="'setting-' + setting.key + '-help'" @change="emit('change', $event)" />
      <div v-else-if="setting.type === 'accent'" class="accent-editor">
        <WallSelect :id="'setting-' + setting.key" :model-value="showCustom ? 'custom' : accentChoice" :options="accentOptions" :disabled="disabled || busy" :aria-describedby="'setting-' + setting.key + '-help'" @change="chooseAccent" />
        <form v-if="showCustom" class="accent-custom" @submit.prevent="applyAccent">
          <label class="sr-only" :for="'setting-' + setting.key + '-hex'">自定义主题色 HEX</label>
          <div class="accent-custom-inputs">
            <input :id="'setting-' + setting.key + '-picker'" class="accent-picker" type="color" :value="pickerColor" :disabled="disabled || busy" aria-label="拾取自定义主题色" @change="pickAccent" />
            <input :id="'setting-' + setting.key + '-hex'" class="accent-hex" type="text" :value="accentDraft" :disabled="disabled || busy" maxlength="7" autocomplete="off" spellcheck="false" placeholder="#397d72" :aria-invalid="!!accentError" :aria-describedby="'setting-' + setting.key + '-custom-help'" @input="editAccent" />
            <button type="submit" class="btn btn-secondary" :disabled="disabled || busy || (!customChanged && !!draftColor)">应用颜色</button>
          </div>
          <p :id="'setting-' + setting.key + '-custom-help'" class="accent-help" :class="{ 'accent-error': accentError }" :role="accentError ? 'alert' : undefined">{{ accentError || '支持 #RGB / #RRGGBB。输入后按 Enter 或应用；拾色完成后保存。' }}</p>
        </form>
      </div>
      <button v-else type="button" class="btn btn-secondary" :disabled="disabled || busy" :aria-label="setting.label + '：' + setting.button" @click="emit('action')"><LoadingIndicator v-if="busy" :size="18" decorative />{{ busy ? '处理中…' : setting.button }}</button>
    </div>
  </div>
</template>

<style scoped>
.setting-control { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 1.5rem; padding: 1.2rem 0; }
.setting-control + .setting-control { border-top: 1px solid var(--border); }
.setting-copy { min-width: 0; }
.setting-name { display: block; margin: 0; font-size: .96rem; font-weight: 600; line-height: 1.6; color: var(--text-primary); cursor: pointer; }
h3.setting-name { cursor: auto; }
.setting-description { color: var(--text-muted); font-size: .84rem; line-height: 1.8; margin: .25rem 0 0; max-width: 43rem; text-wrap: pretty; }
.disabled-reason { display: block; color: var(--text-secondary); margin-top: .25rem; }
.setting-input { display: flex; align-items: center; justify-content: flex-end; min-width: 0; }
.setting-choice-input { min-width: 9rem; max-width: 15rem; font-size: .85rem; }
.setting-input .btn { white-space: normal; min-width: 6.5rem; min-height: max(44px, 2.8rem); font-size: .85rem; }
.switch-target { min-height: max(44px, 2.8rem); display: flex; align-items: center; gap: .6rem; cursor: pointer; padding-inline: .2rem; }
.setting-switch { appearance: none; width: 2.7rem; height: 1.6rem; border-radius: 2rem; border: 1px solid var(--border-strong); background: var(--bg-input); position: relative; flex-shrink: 0; cursor: pointer; transition: background .18s ease; }
.setting-switch::after { content: ''; position: absolute; width: 1.05rem; height: 1.05rem; top: calc(50% - .525rem); left: .2rem; border-radius: 50%; background: var(--text-muted); transition: transform .18s ease; }
.setting-switch:checked { background: var(--accent-2); border-color: var(--accent-2); }
.setting-switch:checked::after { background: #fff; transform: translateX(1.05rem); }
.switch-state { width: 2em; font-size: .78rem; color: var(--text-secondary); }
.setting-disabled .setting-input { opacity: .65; }
.setting-wide { grid-template-columns: minmax(0, 1fr); gap: .7rem; }
.setting-wide .setting-input { justify-content: stretch; }
.accent-editor { width: 100%; max-width: 29rem; }
.accent-custom { margin-top: .65rem; }
.accent-custom-inputs { display: flex; align-items: center; gap: .55rem; }
.accent-picker { width: 2.8rem; min-width: 2.8rem; height: 2.8rem; padding: .25rem; cursor: pointer; }
.accent-hex { width: 8rem; min-width: 5.5rem; flex: 1; font-variant-numeric: tabular-nums; }
.accent-help { margin: .45rem 0 0; color: var(--text-muted); font-size: .76rem; line-height: 1.7; }
.accent-error { color: var(--danger-light); }
@media (max-width: 620px) { .setting-control { gap: .7rem; } .setting-choice-input { min-width: 8rem; max-width: 11rem; } .switch-state { display: none; } }
@media (max-width: 420px) { .setting-choice { grid-template-columns: minmax(0, 1fr); gap: .65rem; } .setting-choice .setting-input { justify-content: stretch; } .setting-choice-input { width: 100%; max-width: none; } .setting-input .btn { min-width: 5.5rem; max-width: 7rem; } .accent-custom-inputs { flex-wrap: wrap; } .accent-custom-inputs .btn { max-width: none; } }
@media (prefers-reduced-motion: reduce) { .setting-switch, .setting-switch::after { transition: none; } }
</style>