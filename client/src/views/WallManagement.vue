<script setup>
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import api, { getApiErrorMessage } from '../api'
import { useUserStore } from '../stores/user'
import { useWallStore } from '../stores/wall'
import LoadingState from '../components/LoadingState.vue'
import LoadingIndicator from '../components/LoadingIndicator.vue'
import ConfirmModal from '../components/ConfirmModal.vue'
import WallSettings from '../components/wall/WallSettings.vue'
import WallSelect from '../components/WallSelect.vue'

const userStore = useUserStore()
const wallStore = useWallStore()
const idPrefix = useId()
const maxSelection = 50
const walls = ref([])
const total = ref(0)
const truncated = ref(false)
const query = ref('')
const activeQuery = ref('')
const loading = ref(false)
const hasLoaded = ref(false)
const fresh = ref(false)
const loadError = ref('')
const actionError = ref('')
const notice = ref('')
const selectedIds = ref([])
const expandedId = ref(null)
const saving = ref(false)
const showConfirm = ref(false)
const pendingBatch = ref(null)
const visibility = ref('')
const approval = ref('')
const invitePolicy = ref('')
let disposed = false
let listVersion = 0
let mutationVersion = 0
let listController = null
let mutationController = null

// 只依赖账号与授权；当前浏览墙的变化不会改变本页的目标或选择。
const scopeKey = computed(() => JSON.stringify([
  userStore.sessionRevision, userStore.user?.id ?? null, userStore.isLoggedIn,
  userStore.perms?.global || [], userStore.perms?.walls || {},
]))
const selectedWalls = computed(() => walls.value.filter(wall => selectedIds.value.includes(wall.id)))
const selectableWalls = computed(() => walls.value.filter(canBatchWall))
const selectionLimit = computed(() => Math.min(selectableWalls.value.length, maxSelection))
const selectionFull = computed(() => selectionLimit.value > 0 && selectedIds.value.length === selectionLimit.value)
const selectionPartial = computed(() => selectedIds.value.length > 0 && !selectionFull.value)
const controlsLocked = computed(() => loading.value || saving.value || showConfirm.value || !fresh.value)
const canSetBase = computed(() => selectedWalls.value.length > 0 && selectedWalls.value.every(wall => wall.permissions.can_manage_settings === true))
const canSetPolicy = computed(() => selectedWalls.value.length > 0 && selectedWalls.value.every(wall => wall.permissions.can_manage_invite_policy === true))
const allOwners = computed(() => selectedWalls.value.length > 0 && selectedWalls.value.every(wall => wall.permissions.is_owner === true))
const visibilityOptions = [
  { value: 'public', label: '公开' }, { value: 'searchable', label: '可搜索' },
  { value: 'invite_only', label: '仅限邀请' }, { value: 'hidden', label: '隐藏' },
]
const policyOptions = computed(() => [
  { value: 'owner', label: '仅墙主' },
  { value: 'managers', label: '墙主与已指定邀请管理者' },
  { value: 'all_members', label: '所有成员' },
].filter(option => allOwners.value || option.value === 'all_members'))
const patch = computed(() => {
  const settings = {}
  if (canSetBase.value && visibility.value) settings.visibility = visibility.value
  if (canSetBase.value && approval.value) settings.require_join_approval = approval.value === 'required'
  if (canSetPolicy.value && policyOptions.value.some(option => option.value === invitePolicy.value)) settings.invite_permission = invitePolicy.value
  return settings
})
const canReview = computed(() => !controlsLocked.value && selectedWalls.value.length > 0 && selectedWalls.value.length <= maxSelection && Object.keys(patch.value).length > 0)
const reviewChanges = computed(() => describeChanges(pendingBatch.value?.settings || {}))
const hidesWalls = computed(() => pendingBatch.value?.settings.visibility === 'hidden')

function canBatchWall(wall) {
  return wall.permissions.can_manage_settings === true || wall.permissions.can_manage_invite_policy === true
}
function normalizeWalls(rows) {
  const seen = new Set()
  return rows.filter(wall => {
    const id = Number(wall?.id)
    if (!Number.isSafeInteger(id) || id <= 0 || seen.has(id) || wall?.permissions?.can_manage_wall !== true) return false
    seen.add(id)
    return true
  }).map(wall => ({ ...wall, id: Number(wall.id) }))
}
function resetPatch() { visibility.value = ''; approval.value = ''; invitePolicy.value = '' }
function cancelReview() { showConfirm.value = false; pendingBatch.value = null }
function scopeCurrent(key) { return !disposed && key === scopeKey.value && userStore.isLoggedIn }
function count(value) { return Number.isSafeInteger(value) && value >= 0 ? value.toLocaleString() : '—' }
function visibilityLabel(value) { return visibilityOptions.find(option => option.value === value)?.label || '未提供' }
function roleLabel(wall) {
  if (wall.permissions.is_owner) return '墙主'
  return ({ admin: '墙管理员', member: '成员', tree_hole: '树洞志愿者' })[wall.wall_role] || '管理者'
}
function describeChanges(settings) {
  const changes = []
  if (settings.visibility) changes.push('可视范围：' + visibilityLabel(settings.visibility))
  if (typeof settings.require_join_approval === 'boolean') changes.push('加入审核：' + (settings.require_join_approval ? '需要审核' : '无需审核'))
  if (settings.invite_permission) changes.push('邀请权限：' + ({ owner: '仅墙主', managers: '墙主与已指定邀请管理者', all_members: '所有成员' })[settings.invite_permission])
  return changes
}

async function loadWalls({ resetSelection = false } = {}) {
  if (disposed || !userStore.isLoggedIn || saving.value) return
  const version = ++listVersion
  const key = scopeKey.value
  listController?.abort()
  const controller = new AbortController()
  listController = controller
  if (resetSelection) { selectedIds.value = []; expandedId.value = null }
  loading.value = true
  fresh.value = false
  loadError.value = ''
  try {
    const { data } = await api.get('/walls/management', {
      params: { q: activeQuery.value }, signal: controller.signal,
      headers: { 'X-Wall-Id': null },
    })
    if (!scopeCurrent(key) || version !== listVersion || controller.signal.aborted) return
    if (!Array.isArray(data?.walls)) throw new Error('校园墙管理列表格式无效')
    walls.value = normalizeWalls(data.walls)
    total.value = Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : walls.value.length
    truncated.value = data.truncated === true
    selectedIds.value = selectedIds.value.filter(id => walls.value.some(wall => wall.id === id && canBatchWall(wall)))
    if (!walls.value.some(wall => wall.id === expandedId.value)) expandedId.value = null
    hasLoaded.value = true
    fresh.value = true
  } catch (error) {
    if (!scopeCurrent(key) || version !== listVersion || controller.signal.aborted || error.code === 'ERR_CANCELED') return
    loadError.value = getApiErrorMessage(error, '校园墙管理列表加载失败，请重试')
    if (error.response?.status === 401 || error.response?.status === 403) {
      walls.value = []; selectedIds.value = []; expandedId.value = null; hasLoaded.value = false
    }
  } finally {
    if (scopeCurrent(key) && version === listVersion) loading.value = false
  }
}
function searchWalls() {
  if (controlsLocked.value && (loading.value || saving.value || showConfirm.value)) return
  activeQuery.value = query.value.trim()
  actionError.value = ''; notice.value = ''
  loadWalls({ resetSelection: true })
}
function toggleWall(wall, checked) {
  if (controlsLocked.value || !canBatchWall(wall)) return
  actionError.value = ''; notice.value = ''
  if (!checked) { selectedIds.value = selectedIds.value.filter(id => id !== wall.id); return }
  if (selectedIds.value.length >= maxSelection) { actionError.value = '每次最多选择 50 面校园墙。'; return }
  selectedIds.value = [...selectedIds.value, wall.id]
}
function toggleAll(checked) {
  if (controlsLocked.value) return
  selectedIds.value = checked ? selectableWalls.value.slice(0, maxSelection).map(wall => wall.id) : []
  actionError.value = ''
  notice.value = checked && selectableWalls.value.length > maxSelection ? '已选择当前结果中的前 50 面校园墙。其余校园墙可在下一批处理。' : ''
}
function openSettings(wall) {
  if (controlsLocked.value || wall.permissions.can_manage_wall !== true) return
  expandedId.value = expandedId.value === wall.id ? null : wall.id
}
function reviewBatch() {
  if (!canReview.value) return
  actionError.value = ''; notice.value = ''
  pendingBatch.value = {
    key: scopeKey.value,
    walls: selectedWalls.value.map(wall => ({ id: wall.id, name: wall.name })),
    settings: { ...patch.value },
  }
  showConfirm.value = true
}
async function applyBatch() {
  const batch = pendingBatch.value
  if (saving.value || !batch || !scopeCurrent(batch.key) || !fresh.value || loading.value) return
  const ids = batch.walls.map(wall => wall.id)
  const valid = ids.length > 0 && ids.length <= maxSelection && ids.every(id => {
    const wall = walls.value.find(item => item.id === id)
    return wall && (!('visibility' in batch.settings || 'require_join_approval' in batch.settings) || wall.permissions.can_manage_settings === true)
      && (!('invite_permission' in batch.settings) || (wall.permissions.can_manage_invite_policy === true && (wall.permissions.is_owner === true || batch.settings.invite_permission === 'all_members')))
  })
  if (!valid) { cancelReview(); actionError.value = '所选校园墙的权限已变化，请刷新后重新选择。'; return }
  showConfirm.value = false
  saving.value = true
  const version = ++mutationVersion
  const controller = new AbortController()
  mutationController = controller
  const body = { wall_ids: ids, settings: batch.settings }
  if (batch.settings.visibility === 'hidden') body.confirm_hidden = true
  try {
    const { data } = await api.post('/walls/management/batch', body, {
      signal: controller.signal, headers: { 'X-Wall-Id': null },
    })
    if (!scopeCurrent(batch.key) || version !== mutationVersion || controller.signal.aborted) return
    notice.value = data?.message || ('已更新 ' + ids.length + ' 面校园墙。')
    selectedIds.value = []
    expandedId.value = null
    resetPatch()
    pendingBatch.value = null
    saving.value = false
    await Promise.all([loadWalls(), wallStore.fetchMyWalls({ preserveSelection: true })])
    if (scopeCurrent(batch.key) && wallStore.loadError) notice.value += ' 已保存，但导航墙列表刷新失败，请稍后刷新。'
  } catch (error) {
    if (!scopeCurrent(batch.key) || version !== mutationVersion || controller.signal.aborted || error.code === 'ERR_CANCELED') return
    actionError.value = getApiErrorMessage(error, '批量保存失败，请核对后重试。')
    pendingBatch.value = null
    // 拒绝整批时保留选择与表单；重新取回授权结果后才能再次提交。
    saving.value = false
    await loadWalls()
  } finally {
    if (scopeCurrent(batch.key) && version === mutationVersion) saving.value = false
  }
}
async function onWallUpdated() {
  if (!userStore.isLoggedIn || disposed) return
  await Promise.all([loadWalls(), wallStore.fetchMyWalls({ preserveSelection: true })])
}

watch([canSetBase, canSetPolicy, allOwners], () => {
  if (!canSetBase.value) { visibility.value = ''; approval.value = '' }
  if (!canSetPolicy.value || !policyOptions.value.some(option => option.value === invitePolicy.value)) invitePolicy.value = ''
})
watch(scopeKey, () => {
  listController?.abort(); mutationController?.abort(); ++listVersion; ++mutationVersion
  walls.value = []; total.value = 0; truncated.value = false; selectedIds.value = []; expandedId.value = null
  hasLoaded.value = false; fresh.value = false; loading.value = false; saving.value = false
  loadError.value = ''; actionError.value = ''; notice.value = ''; query.value = ''; activeQuery.value = ''
  cancelReview(); resetPatch()
  if (userStore.isLoggedIn) loadWalls()
}, { immediate: true, flush: 'sync' })
onBeforeUnmount(() => {
  disposed = true; ++listVersion; ++mutationVersion
  listController?.abort(); mutationController?.abort()
})
</script>

<template>
  <div class="wall-management">
    <header class="management-header glass-strong">
      <div>
        <h1>校园墙集中管理</h1>
        <p class="text-muted">集中查看你有权管理的校园墙，选择后可统一调整设置。</p>
      </div>
      <RouterLink to="/walls" class="btn btn-secondary btn-sm">返回我的校园墙</RouterLink>
    </header>

    <form class="management-toolbar glass" role="search" @submit.prevent="searchWalls">
      <label class="sr-only" :for="idPrefix + '-search'">搜索可管理的校园墙</label>
      <input :id="idPrefix + '-search'" v-model="query" type="search" maxlength="100" placeholder="搜索校园墙名称" :disabled="saving || showConfirm" />
      <button class="btn btn-primary btn-sm" :disabled="loading || saving || showConfirm">搜索</button>
      <button type="button" class="btn btn-secondary btn-sm" :disabled="loading || saving || showConfirm" @click="loadWalls()">
        <LoadingIndicator v-if="loading" :size="16" decorative />刷新
      </button>
    </form>
    <p v-if="notice" class="management-notice glass" role="status">{{ notice }}</p>
    <p v-if="loadError" class="management-error glass" role="alert">{{ loadError }}{{ hasLoaded ? ' 当前显示上次结果，刷新成功后可继续操作。' : '' }}</p>
    <p v-if="actionError" class="management-error glass" role="alert">{{ actionError }}</p>
    <LoadingState v-if="loading && !hasLoaded" label="正在加载可管理的校园墙…" />

    <template v-if="hasLoaded">
      <div class="selection-toolbar glass" :aria-busy="loading">
        <label class="selection-control">
          <input type="checkbox" :checked="selectionFull" :indeterminate="selectionPartial" :disabled="controlsLocked || !selectionLimit" @change="toggleAll($event.target.checked)" />
          <span>{{ selectableWalls.length > maxSelection ? '选择当前结果前 50 面' : '全选当前结果' }}</span>
        </label>
        <span class="text-muted">已选 {{ selectedIds.length }} / {{ maxSelection }} · 共 {{ count(total) }} 面{{ activeQuery ? '匹配' : '可管理' }}校园墙</span>
        <button v-if="selectedIds.length" type="button" class="btn btn-secondary btn-sm" :disabled="controlsLocked" @click="selectedIds = []; resetPatch()">清除选择</button>
      </div>
      <p v-if="truncated" class="result-hint text-muted">当前显示 {{ walls.length }} 面校园墙，请搜索名称缩小范围后继续管理。</p>

      <section v-if="selectedWalls.length" class="batch-panel glass" aria-labelledby="batch-title" :aria-busy="saving">
        <div class="batch-heading"><h2 id="batch-title">批量设置</h2><span class="text-muted">应用到所选 {{ selectedWalls.length }} 面校园墙</span></div>
        <p class="text-muted">每项默认保持原设置。仅显示所选校园墙均有权限修改的项目。</p>
        <fieldset class="batch-fields" :disabled="controlsLocked">
          <template v-if="canSetBase">
            <div class="batch-field">
              <label :for="idPrefix + '-visibility'">可视范围</label>
              <WallSelect :id="idPrefix + '-visibility'" v-model="visibility" :disabled="controlsLocked" :options="[{ value: '', label: '不更改' }, ...visibilityOptions]" />
            </div>
            <div class="batch-field">
              <label :for="idPrefix + '-approval'">加入审核</label>
              <WallSelect :id="idPrefix + '-approval'" v-model="approval" :disabled="controlsLocked" :options="[{ value: '', label: '不更改' }, { value: 'required', label: '需要审核' }, { value: 'open', label: '无需审核' }]" />
            </div>
          </template>
          <div v-if="canSetPolicy" class="batch-field">
            <label :for="idPrefix + '-policy'">邀请权限</label>
            <WallSelect :id="idPrefix + '-policy'" v-model="invitePolicy" :disabled="controlsLocked" :options="[{ value: '', label: '不更改' }, ...policyOptions]" />
          </div>
        </fieldset>
        <p v-if="!canSetBase && !canSetPolicy" class="text-muted">所选校园墙没有共同可修改的设置，请按权限分批选择。</p>
        <p v-if="canSetPolicy && !allOwners" class="field-hint text-muted">所选校园墙包含你以指定管理者身份管理的墙，仅支持将邀请权限设为“所有成员”。</p>
        <p v-if="visibility === 'hidden'" class="hidden-warning">隐藏后将不出现在发现或搜索中。提交前请核对全部目标校园墙。</p>
        <div class="batch-actions"><button type="button" class="btn btn-primary" :disabled="!canReview" @click="reviewBatch"><LoadingIndicator v-if="saving" :size="18" decorative />{{ saving ? '正在应用…' : '检查并应用' }}</button></div>
      </section>

      <div v-if="!walls.length" class="management-empty glass">
        <h2>{{ activeQuery ? '没有匹配的校园墙' : '暂无可管理的校园墙' }}</h2>
        <p class="text-muted">{{ activeQuery ? '试试其他名称，或清空搜索。' : '只有获得相应管理权限的校园墙会显示在这里。' }}</p>
      </div>
      <section v-else class="wall-list" aria-label="可管理的校园墙" :aria-busy="loading">
        <article v-for="wall in walls" :key="wall.id" class="management-wall glass" :class="{ selected: selectedIds.includes(wall.id) }">
          <div class="wall-summary">
            <input class="wall-checkbox" type="checkbox" :aria-label="'选择' + wall.name" :checked="selectedIds.includes(wall.id)" :disabled="controlsLocked || !canBatchWall(wall) || (!selectedIds.includes(wall.id) && selectedIds.length >= maxSelection)" @change="toggleWall(wall, $event.target.checked)" />
            <div class="wall-description">
              <div class="wall-title"><h2>{{ wall.name }}</h2><span class="wall-tag">{{ roleLabel(wall) }}</span><span class="wall-tag">{{ visibilityLabel(wall.visibility) }}</span></div>
              <p class="text-muted wall-intro">{{ wall.description || '暂无简介' }}</p>
              <dl class="wall-metrics">
                <div><dt>成员</dt><dd>{{ count(wall.member_count) }}</dd></div>
                <div><dt>待审</dt><dd>{{ count(wall.pending_members) }}</dd></div>
                <div><dt>动态</dt><dd>{{ count(wall.post_count) }}</dd></div>
                <div><dt>有效邀请码</dt><dd>{{ count(wall.active_invites) }}</dd></div>
                <div v-if="wall.invite_statistics_complete === true && Number.isSafeInteger(wall.invite_used_users)"><dt>邀请码使用人数</dt><dd>{{ count(wall.invite_used_users) }} 人</dd></div>
                <div><dt>成功使用次数</dt><dd>{{ count(wall.invite_use_count) }} 次</dd></div>
              </dl>
              <p v-if="wall.invite_statistics_complete !== true" class="field-hint text-muted">历史邀请码人数统计不完整，使用次数不等同于人数。</p>
              <p v-if="!canBatchWall(wall)" class="field-hint text-muted">当前仅可查看，无法批量修改。</p>
            </div>
            <button type="button" class="btn btn-secondary btn-sm wall-manage-button" :disabled="controlsLocked" :aria-expanded="expandedId === wall.id" :aria-controls="idPrefix + '-settings-' + wall.id" @click="openSettings(wall)">{{ expandedId === wall.id ? '收起管理' : '独立管理' }}</button>
          </div>
          <fieldset v-if="expandedId === wall.id" :id="idPrefix + '-settings-' + wall.id" class="wall-settings-shell" :disabled="saving || showConfirm || !fresh">
            <legend class="sr-only">{{ wall.name }}的独立管理</legend>
            <p class="settings-target">正在管理：<strong>{{ wall.name }}</strong></p>
            <WallSettings :wall-id="wall.id" :wall="wall" @updated="onWallUpdated" />
          </fieldset>
        </article>
      </section>
    </template>

    <ConfirmModal :show="showConfirm" title="确认批量修改校园墙" :message="'请核对以下 ' + (pendingBatch?.walls.length || 0) + ' 面校园墙及变更。'" :confirm-text="hidesWalls ? '确认隐藏并应用' : '确认应用'" :danger="hidesWalls" @confirm="applyBatch" @cancel="cancelReview">
      <div class="batch-review">
        <h4>将要修改</h4><ul><li v-for="change in reviewChanges" :key="change">{{ change }}</li></ul>
        <h4>目标校园墙</h4><ol><li v-for="wall in pendingBatch?.walls || []" :key="wall.id">{{ wall.name }} <span class="text-muted">#{{ wall.id }}</span></li></ol>
        <p v-if="hidesWalls" class="hidden-warning">这些校园墙将从发现和搜索中隐藏。确认后整批应用，请确保保留管理入口。</p>
      </div>
    </ConfirmModal>
  </div>
</template>

<style scoped>
.wall-management { max-width: 960px; margin: 0 auto; padding: 16px; }
.management-header { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 20px; border-radius: var(--radius-lg); margin-bottom: 16px; }
.management-header h1 { font-size: var(--font-xl); margin: 0 0 6px; }
.management-header p, .batch-panel > p { font-size: var(--font-sm); margin: 0; }
.management-header > .btn { flex-shrink: 0; }
.management-toolbar, .selection-toolbar { display: flex; align-items: center; gap: 10px; padding: 12px; border-radius: var(--radius-md); margin-bottom: 12px; }
.management-toolbar input { flex: 1; min-width: 0; }
.selection-toolbar { flex-wrap: wrap; font-size: var(--font-sm); }
.selection-toolbar > .text-muted { margin-left: auto; }
.selection-control { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
.selection-control input, .wall-checkbox { flex-shrink: 0; width: 18px; height: 18px; margin: 0; }
.management-notice, .management-error { padding: 12px 16px; margin: 0 0 12px; border-radius: var(--radius-md); font-size: var(--font-sm); overflow-wrap: anywhere; }
.management-notice { color: var(--success); }
.management-error { color: var(--danger); }
.result-hint { font-size: var(--font-sm); margin: 0 0 12px; }
.batch-panel { padding: 16px; border-radius: var(--radius-lg); margin-bottom: 16px; }
.batch-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; margin-bottom: 6px; }
.batch-heading h2 { font-size: var(--font-lg); margin: 0; }
.batch-heading span, .field-hint { font-size: var(--font-sm); }
.batch-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; border: 0; padding: 0; margin: 16px 0 12px; min-width: 0; }
.batch-field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.batch-field label { font-size: var(--font-sm); font-weight: 600; }
.batch-field :deep(.wall-select) { width: 100%; min-width: 0; }
.batch-actions { display: flex; justify-content: flex-end; margin-top: 14px; }
.wall-list { display: grid; gap: 12px; }
.management-wall { padding: 16px; border-radius: var(--radius-lg); min-width: 0; }
.management-wall.selected { border-color: color-mix(in srgb, var(--accent-1) 46%, var(--border)); }
.wall-summary { display: flex; align-items: flex-start; gap: 12px; }
.wall-checkbox { margin-top: 5px; }
.wall-description { flex: 1; min-width: 0; }
.wall-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wall-title h2 { font-size: var(--font-lg); margin: 0; overflow-wrap: anywhere; }
.wall-tag { padding: 2px 8px; border: 1px solid var(--border); border-radius: var(--radius-pill); font-size: var(--font-xs); color: var(--text-secondary); }
.wall-intro { margin: 6px 0 12px; font-size: var(--font-sm); overflow-wrap: anywhere; white-space: pre-wrap; }
.wall-metrics { display: flex; flex-wrap: wrap; gap: 8px 20px; margin: 0; }
.wall-metrics > div { display: flex; gap: 6px; font-size: var(--font-sm); }
.wall-metrics dt { color: var(--text-muted); }
.wall-metrics dd { margin: 0; font-variant-numeric: tabular-nums; font-weight: 600; }
.wall-manage-button { flex-shrink: 0; }
.field-hint { margin: 8px 0 0; }
.wall-settings-shell { margin: 16px 0 0; padding: 16px 0 0; border: 0; border-top: 1px solid var(--border); min-width: 0; }
.settings-target { font-size: var(--font-sm); margin: 0 0 16px; overflow-wrap: anywhere; }
.management-empty { text-align: center; padding: 32px 20px; border-radius: var(--radius-lg); }
.management-empty h2 { font-size: var(--font-lg); margin: 0 0 8px; }
.management-empty p { font-size: var(--font-sm); margin: 0; }
.batch-review { font-size: var(--font-sm); overflow-wrap: anywhere; }
.batch-review h4 { font-size: var(--font-sm); margin: 14px 0 6px; }
.batch-review ul, .batch-review ol { padding-left: 22px; margin: 0; }
.batch-review ol { max-height: 180px; overflow-y: auto; }
.batch-review li { margin: 4px 0; }
.hidden-warning { color: var(--warning); font-size: var(--font-sm); margin: 10px 0 0; }
@media (max-width: 600px) {
  .wall-management { padding: 10px 0; }
  .management-header { padding: 16px; flex-direction: column; align-items: flex-start; gap: 12px; }
  .management-toolbar { flex-wrap: wrap; }
  .management-toolbar input { flex-basis: 100%; }
  .management-toolbar .btn { flex: 1; }
  .selection-toolbar > .text-muted { margin-left: 0; }
  .batch-fields { grid-template-columns: minmax(0, 1fr); }
  .management-wall { padding: 12px; }
  .wall-summary { display: grid; grid-template-columns: 18px minmax(0, 1fr); gap: 10px; }
  .wall-manage-button { grid-column: 2; justify-self: start; }
  .wall-metrics { gap: 6px 14px; }
}
</style>
