<script setup>
import LoadingState from '../LoadingState.vue'
import LoadingIndicator from '../LoadingIndicator.vue'
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import api, { getApiErrorMessage } from '../../api'
import { useWallStore } from '../../stores/wall'
import { useUserStore } from '../../stores/user'
import { useToast } from '../../composables/useToast'
import WallSelect from '../WallSelect.vue'

const props = defineProps({
  wallId: { type: Number, default: null },
  wall: { type: Object, default: null },
})
const emit = defineEmits(['updated'])
const wallStore = useWallStore()
const userStore = useUserStore()
const toast = useToast()
const idPrefix = useId()
const wallId = computed(() => {
  const value = Number(props.wallId ?? wallStore.currentWallId)
  return Number.isSafeInteger(value) && value > 0 ? value : null
})
const permissionKey = computed(() => JSON.stringify(userStore.perms?.walls?.[wallId.value] || []))
const scopeKey = computed(() => JSON.stringify([wallId.value, userStore.sessionRevision, userStore.user?.id ?? null, !!userStore.token, permissionKey.value]))

const loading = ref(false)
const settingsError = ref('')
const invitesError = ref('')
const stationError = ref('')
const settingsWall = ref(null)
const permissions = ref({})
const inviteRows = ref([])
const inviteStatistics = ref(null)
const sentInvitations = ref([])
const incomingInvitations = ref([])
const managerCandidates = ref([])
const managersError = ref('')
const managersLoading = ref(false)
const feedback = ref('')
const feedbackType = ref('success')
const baseSaving = ref(false)
const policySaving = ref(false)
const creatingCode = ref(false)
const sendingStation = ref(false)
const revokeBusyId = ref(null)
const decisionBusyId = ref(null)
const pendingRevokeId = ref(null)
const codeDuration = ref('24h')
const maxUsesUnlimited = ref(false)
const maxUses = ref('1')
const stationUsername = ref('')
const baseForm = ref({ description: '', require_join_approval: true, visibility: 'public' })
const policyForm = ref({ invite_permission: 'owner', invite_manager_ids: [] })
const originalWall = ref(null)
const hiddenConfirmed = ref(false)
const inviteDurations = [
  { value: '8h', label: '8 小时' }, { value: '24h', label: '24 小时' },
  { value: '7d', label: '7 天' }, { value: '14d', label: '14 天' },
  { value: '1m', label: '1 个月' }, { value: '6m', label: '6 个月' },
  { value: '1y', label: '1 年' }, { value: 'permanent', label: '永久有效' },
]
const visibilityOptions = [
  { value: 'public', label: '公开', description: '出现在公开墙列表，任何人都可以浏览并通过搜索找到。' },
  { value: 'searchable', label: '可搜索', description: '不列入公开墙列表，但可以通过名称搜索找到并查看。' },
  { value: 'invite_only', label: '仅限邀请', description: '不会出现在公开列表或搜索中；新成员需要有效邀请码才能加入。' },
  { value: 'hidden', label: '隐藏', description: '完全隐藏，不出现在发现或搜索中；请确认仍能通过管理入口访问。' },
]

const canManageSettings = computed(() => permissions.value.can_manage_settings === true)
const canManagePolicy = computed(() => permissions.value.can_manage_invite_policy === true || permissions.value.can_manage_invite_settings === true)
const isOwner = computed(() => permissions.value.is_owner === true || (settingsWall.value && userStore.user?.id != null && Number(settingsWall.value.owner_id) === Number(userStore.user.id)))
const invitePermissionOptions = computed(() => [
  { value: 'owner', label: '仅墙主' },
  { value: 'managers', label: '墙主与指定邀请管理者' },
  { value: 'all_members', label: '所有成员' },
].filter(option => isOwner.value || option.value === 'all_members' || option.value === policyForm.value.invite_permission))
const canGenerateInvites = computed(() => permissions.value.can_generate_invites === true || permissions.value.can_generate_invite === true)
const hiddenTransition = computed(() => baseForm.value.visibility === 'hidden' && originalWall.value?.visibility !== 'hidden')
const baseDirty = computed(() => {
  const original = originalWall.value
  if (!original) return false
  return baseForm.value.description !== (original.description || '') ||
    baseForm.value.require_join_approval !== (original.require_join_approval !== 0 && original.require_join_approval !== false) ||
    baseForm.value.visibility !== (original.visibility || 'public')
})
const policyDirty = computed(() => {
  const original = originalWall.value
  if (!original) return false
  const oldManagers = (original.invite_manager_ids || []).map(Number).sort((a, b) => a - b)
  const newManagers = policyForm.value.invite_manager_ids.map(Number).sort((a, b) => a - b)
  return policyForm.value.invite_permission !== (original.invite_permission || 'owner') ||
    (isOwner.value && JSON.stringify(oldManagers) !== JSON.stringify(newManagers))
})
const canSaveBase = computed(() => canManageSettings.value && baseDirty.value && !baseSaving.value && (!hiddenTransition.value || hiddenConfirmed.value))
const canSavePolicy = computed(() => canManagePolicy.value && policyDirty.value && !policySaving.value)
const visibleIncomingInvitations = computed(() => incomingInvitations.value.filter(invitation => Number(invitation.wall_id) === wallId.value))
const inviteGroupId = idPrefix + '-visibility'
const maxUsesId = idPrefix + '-max-uses'
const usernameId = idPrefix + '-station-user'
const hasLoadedSettings = computed(() => !!settingsWall.value)

let disposed = false
let loadSequence = 0
let inviteSequence = 0
let sentSequence = 0
let incomingSequence = 0
let managerSequence = 0
let activeController = null

function currentScope(sequence, key, controller) {
  return !disposed && sequence === loadSequence && key === scopeKey.value && !controller?.signal.aborted
}
function captureScope() { return { id: wallId.value, key: scopeKey.value } }
function scopeStillCurrent(scope) { return !disposed && !!scope.id && scope.id === wallId.value && scope.key === scopeKey.value }
function wallPath(id = wallId.value) { return '/walls/' + encodeURIComponent(String(id)) }
function wallConfig(id, extra = {}) {
  return { ...extra, headers: { ...extra.headers, 'X-Wall-Id': String(id) } }
}
function resetState() {
  settingsWall.value = null
  permissions.value = {}
  inviteRows.value = []
  inviteStatistics.value = null
  sentInvitations.value = []
  incomingInvitations.value = []
  managerCandidates.value = []
  originalWall.value = null
  baseForm.value = { description: '', require_join_approval: true, visibility: 'public' }
  policyForm.value = { invite_permission: 'owner', invite_manager_ids: [] }
  settingsError.value = ''
  invitesError.value = ''
  stationError.value = ''
  managersError.value = ''
  feedback.value = ''
  hiddenConfirmed.value = false
  pendingRevokeId.value = null
}
function setFeedback(message, type = 'success') {
  feedback.value = message
  feedbackType.value = type
}
function flagSet(data) {
  return data?.permissions && typeof data.permissions === 'object' ? { ...data.permissions, ...data } : (data || {})
}
function normalizeWall(wall) {
  if (!wall || typeof wall !== 'object') return null
  return {
    ...wall,
    description: typeof wall.description === 'string' ? wall.description : '',
    require_join_approval: wall.require_join_approval !== 0 && wall.require_join_approval !== false,
    visibility: ['public', 'searchable', 'invite_only', 'hidden'].includes(wall.visibility) ? wall.visibility : 'public',
    invite_permission: ['owner', 'managers', 'all_members'].includes(wall.invite_permission) ? wall.invite_permission : 'owner',
    invite_manager_ids: Array.isArray(wall.invite_manager_ids) ? wall.invite_manager_ids.map(Number).filter(Number.isSafeInteger) : [],
  }
}
function applySettings(data) {
  const nextWall = normalizeWall(data?.wall || data)
  if (!nextWall) throw new Error('校园墙设置数据格式无效')
  settingsWall.value = nextWall
  originalWall.value = { ...nextWall, invite_manager_ids: [...nextWall.invite_manager_ids] }
  baseForm.value = {
    description: nextWall.description,
    require_join_approval: nextWall.require_join_approval,
    visibility: nextWall.visibility,
  }
  policyForm.value = {
    invite_permission: nextWall.invite_permission,
    invite_manager_ids: [...nextWall.invite_manager_ids],
  }
  permissions.value = flagSet(data)
}
function permissionsFrom(data) {
  const flags = flagSet(data)
  permissions.value = { ...permissions.value, ...flags }
}
function inviteList(data) {
  if (Array.isArray(data?.invites)) return data.invites
  if (Array.isArray(data)) return data
  return []
}
function countValue(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}
function formatCount(value) {
  return countValue(value)?.toLocaleString() ?? '—'
}
function applyInviteData(data) {
  inviteRows.value = inviteList(data)
  const statistics = data?.statistics
  inviteStatistics.value = statistics && typeof statistics === 'object' && !Array.isArray(statistics) ? {
    used_users: countValue(statistics.used_users),
    tracked_users: countValue(statistics.tracked_users),
    use_count: countValue(statistics.use_count),
    total_invites: countValue(statistics.total_invites),
    active_invites: countValue(statistics.active_invites),
    statistics_complete: statistics.statistics_complete === true && countValue(statistics.used_users) !== null,
  } : null
  permissionsFrom(data)
}
function inviteUsageLabel(invite) {
  const complete = invite.statistics_complete === true && countValue(invite.used_users) !== null
  return (complete ? '已使用 ' : '已记录 ') + formatCount(complete ? invite.used_users : invite.tracked_users) + ' 人 · ' + formatCount(invite.use_count) + ' 次'
}
function invitationList(data) {
  if (Array.isArray(data?.invitations)) return data.invitations
  return []
}
function reportError(error, fallback) {
  const message = getApiErrorMessage(error, fallback)
  setFeedback(message, 'error')
  toast.error(message)
  return message
}

async function loadScope() {
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  const sequence = ++loadSequence
  const codeSequence = ++inviteSequence
  const key = scopeKey.value
  const id = wallId.value
  resetState()
  if (!id) {
    loading.value = false
    settingsError.value = '请先选择一面校园墙。'
    return
  }
  loading.value = true
  const base = wallPath(id)
  const results = await Promise.allSettled([
    api.get(base + '/settings', wallConfig(id, { signal: controller.signal })),
    api.get(base + '/invites', wallConfig(id, { signal: controller.signal })),
    api.get('/walls/invitations', wallConfig(id, { signal: controller.signal })),
  ])
  if (!currentScope(sequence, key, controller)) return

  const [settingsResult, inviteResult, incomingResult] = results
  if (settingsResult.status === 'fulfilled') {
    try { applySettings(settingsResult.value.data) }
    catch (error) { settingsError.value = error.message || '校园墙设置数据格式无效' }
  } else {
    settingsError.value = getApiErrorMessage(settingsResult.reason, '校园墙设置加载失败，请重试')
  }
  if (codeSequence === inviteSequence) {
    if (inviteResult.status === 'fulfilled') {
      applyInviteData(inviteResult.value.data)
    } else {
      invitesError.value = getApiErrorMessage(inviteResult.reason, '邀请码列表加载失败，请重试')
    }
  }
  if (incomingResult.status === 'fulfilled') {
    incomingInvitations.value = invitationList(incomingResult.value.data)
  } else if (incomingResult.reason?.response?.status !== 404) {
    stationError.value = getApiErrorMessage(incomingResult.reason, '站内邀请加载失败，请重试')
  }
  loading.value = false

  if (canManagePolicy.value && isOwner.value) loadManagerCandidates({ id, key }, controller)
  if (canGenerateInvites.value) loadSentInvitations({ id, key }, controller)
}
async function loadManagerCandidates(scope = captureScope(), controller = null) {
  if (!scope.id || !isOwner.value) return
  const sequence = ++managerSequence
  managersLoading.value = true
  try {
    const { data } = await api.get(wallPath(scope.id) + '/members', wallConfig(scope.id, {
      params: { status: 'active' }, signal: controller?.signal,
    }))
    if (!scopeStillCurrent(scope) || sequence !== managerSequence) return
    const rows = Array.isArray(data) ? data : Array.isArray(data?.members) ? data.members : []
    managerCandidates.value = rows.filter(row => row.status === 'active').map(row => ({
      id: Number(row.user_id ?? row.id),
      label: row.nickname || row.username || ('成员 ' + (row.user_id ?? row.id)),
      username: row.username || '',
    })).filter(row => Number.isSafeInteger(row.id))
    managersError.value = ''
  } catch (error) {
    if (!scopeStillCurrent(scope) || controller?.signal.aborted) return
    managersError.value = getApiErrorMessage(error, '可邀请管理者列表加载失败')
  } finally {
    if (scopeStillCurrent(scope) && sequence === managerSequence) managersLoading.value = false
  }
}
async function loadSentInvitations(scope = captureScope(), controller = null) {
  if (!scope.id || !canGenerateInvites.value) return
  const sequence = ++sentSequence
  try {
    const { data } = await api.get(wallPath(scope.id) + '/invitations', wallConfig(scope.id, { signal: controller?.signal }))
    if (!scopeStillCurrent(scope) || sequence !== sentSequence) return
    sentInvitations.value = invitationList(data)
  } catch (error) {
    if (!scopeStillCurrent(scope) || controller?.signal.aborted) return
    if (error?.response?.status !== 404) stationError.value = getApiErrorMessage(error, '站内邀请列表加载失败')
  }
}
async function refreshCodes(scope = captureScope()) {
  if (!scope.id) return
  const sequence = ++inviteSequence
  try {
    const { data } = await api.get(wallPath(scope.id) + '/invites', wallConfig(scope.id))
    if (!scopeStillCurrent(scope) || sequence !== inviteSequence) return
    applyInviteData(data)
    invitesError.value = ''
  } catch (error) {
    if (!scopeStillCurrent(scope) || sequence !== inviteSequence) return
    inviteStatistics.value = null
    invitesError.value = getApiErrorMessage(error, '邀请码列表加载失败，请重试')
  }
}
async function refreshIncoming(scope = captureScope()) {
  const sequence = ++incomingSequence
  try {
    const { data } = await api.get('/walls/invitations', wallConfig(scope.id))
    if (!scopeStillCurrent(scope) || sequence !== incomingSequence) return
    incomingInvitations.value = invitationList(data)
  } catch (error) {
    if (!scopeStillCurrent(scope) || sequence !== incomingSequence) return
    stationError.value = getApiErrorMessage(error, '站内邀请列表加载失败')
  }
}
watch(scopeKey, () => { loadScope() }, { immediate: true, flush: 'sync' })
onBeforeUnmount(() => {
  disposed = true
  loadSequence++
  inviteSequence++
  sentSequence++
  incomingSequence++
  managerSequence++
  activeController?.abort()
  activeController = null
})

async function saveBaseSettings() {
  if (!canSaveBase.value || !wallId.value) return
  baseSaving.value = true
  const scope = captureScope()
  const payload = {
    description: baseForm.value.description,
    require_join_approval: baseForm.value.require_join_approval,
    visibility: baseForm.value.visibility,
  }
  try {
    const { data } = await api.put(wallPath(scope.id) + '/settings', payload, wallConfig(scope.id))
    if (!scopeStillCurrent(scope)) return
    if (data?.wall) {
      const updated = normalizeWall({ ...settingsWall.value, ...data.wall })
      settingsWall.value = updated
      originalWall.value = { ...updated, invite_manager_ids: [...updated.invite_manager_ids] }
      baseForm.value = { description: updated.description, require_join_approval: updated.require_join_approval, visibility: updated.visibility }
    } else {
      originalWall.value = { ...originalWall.value, ...payload }
      settingsWall.value = { ...settingsWall.value, ...payload }
    }
    hiddenConfirmed.value = false
    setFeedback(data?.message || '校园墙可视性设置已保存。')
    toast.success(data?.message || '校园墙可视性设置已保存')
    emit('updated', settingsWall.value)
  } catch (error) {
    if (scopeStillCurrent(scope)) reportError(error, '保存校园墙可视性设置失败')
  } finally {
    if (scopeStillCurrent(scope)) baseSaving.value = false
    else baseSaving.value = false
  }
}
async function saveInvitePolicy() {
  if (!canSavePolicy.value || !wallId.value) return
  policySaving.value = true
  const scope = captureScope()
  const payload = { invite_permission: policyForm.value.invite_permission }
  if (isOwner.value) payload.invite_manager_ids = policyForm.value.invite_manager_ids.map(Number)
  try {
    const { data } = await api.put(wallPath(scope.id) + '/settings', payload, wallConfig(scope.id))
    if (!scopeStillCurrent(scope)) return
    if (data?.wall) {
      const updated = normalizeWall({ ...settingsWall.value, ...data.wall })
      settingsWall.value = updated
      originalWall.value = { ...updated, invite_manager_ids: [...updated.invite_manager_ids] }
      policyForm.value = { invite_permission: updated.invite_permission, invite_manager_ids: [...updated.invite_manager_ids] }
    } else {
      originalWall.value = { ...originalWall.value, ...payload, ...(isOwner.value ? { invite_manager_ids: [...payload.invite_manager_ids] } : {}) }
      settingsWall.value = { ...settingsWall.value, ...payload, ...(isOwner.value ? { invite_manager_ids: [...payload.invite_manager_ids] } : {}) }
    }
    setFeedback(data?.message || '邀请码权限已保存。')
    toast.success(data?.message || '邀请码权限已保存')
    emit('updated', settingsWall.value)
  } catch (error) {
    if (scopeStillCurrent(scope)) reportError(error, '保存邀请码权限失败')
  } finally { policySaving.value = false }
}
function resetBaseForm() {
  if (!originalWall.value) return
  baseForm.value = { description: originalWall.value.description, require_join_approval: originalWall.value.require_join_approval, visibility: originalWall.value.visibility }
  hiddenConfirmed.value = false
}
function resetPolicyForm() {
  if (!originalWall.value) return
  policyForm.value = { invite_permission: originalWall.value.invite_permission, invite_manager_ids: [...originalWall.value.invite_manager_ids] }
}
async function createCode() {
  if (!canGenerateInvites.value || creatingCode.value || !wallId.value) return
  if (!maxUsesUnlimited.value && (!Number.isSafeInteger(Number(maxUses.value)) || Number(maxUses.value) < 1)) {
    setFeedback('请输入大于 0 的整数，或选择不限使用次数。', 'error')
    return
  }
  creatingCode.value = true
  const scope = captureScope()
  try {
    const { data } = await api.post(wallPath(scope.id) + '/invites', {
      duration: codeDuration.value,
      max_uses: maxUsesUnlimited.value ? null : Number(maxUses.value),
    }, wallConfig(scope.id))
    if (!scopeStillCurrent(scope)) return
    if (data?.invite) inviteRows.value = [data.invite, ...inviteRows.value.filter(row => row.id !== data.invite.id)]
    setFeedback('邀请码已生成，请复制并分享给需要加入的人。')
    toast.success('邀请码已生成')
    await refreshCodes(scope)
  } catch (error) {
    if (scopeStillCurrent(scope)) reportError(error, '生成邀请码失败')
  } finally { creatingCode.value = false }
}
async function copyCode(code) {
  const value = String(code || '')
  if (!value) return
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(value)
    else {
      const input = document.createElement('textarea')
      input.value = value
      input.setAttribute('readonly', '')
      input.style.position = 'fixed'
      input.style.opacity = '0'
      document.body.appendChild(input)
      input.select()
      const copied = document.execCommand('copy')
      input.remove()
      if (!copied) throw new Error('COPY_FAILED')
    }
    setFeedback('邀请码已复制。')
    toast.success('邀请码已复制')
  } catch {
    setFeedback('无法自动复制，请选中邀请码后手动复制。', 'error')
    toast.error('无法自动复制，请手动复制邀请码')
  }
}
async function revokeCode(invite) {
  if (!invite?.id || !invite.can_invalidate || revokeBusyId.value != null || !wallId.value) return
  revokeBusyId.value = invite.id
  const scope = captureScope()
  try {
    await api.post(wallPath(scope.id) + '/invites/' + encodeURIComponent(String(invite.id)) + '/invalidate', {}, wallConfig(scope.id))
    if (!scopeStillCurrent(scope)) return
    pendingRevokeId.value = null
    setFeedback('邀请码已撤销。')
    toast.success('邀请码已撤销')
    await refreshCodes(scope)
  } catch (error) {
    if (scopeStillCurrent(scope)) reportError(error, '撤销邀请码失败')
  } finally { revokeBusyId.value = null }
}
async function sendStationInvitation() {
  const username = stationUsername.value.trim()
  if (!canGenerateInvites.value || sendingStation.value || !wallId.value || !username) return
  sendingStation.value = true
  const scope = captureScope()
  try {
    const { data } = await api.post(wallPath(scope.id) + '/invitations', { username }, wallConfig(scope.id))
    if (!scopeStillCurrent(scope)) return
    stationUsername.value = ''
    setFeedback('站内邀请已发送。')
    toast.success('站内邀请已发送')
    if (data?.invitation) sentInvitations.value = [data.invitation, ...sentInvitations.value.filter(row => row.id !== data.invitation.id)]
    await loadSentInvitations(scope)
  } catch (error) {
    if (scopeStillCurrent(scope)) reportError(error, '发送站内邀请失败')
  } finally { sendingStation.value = false }
}
async function decideInvitation(invitation, decision) {
  if (!invitation?.id || decisionBusyId.value != null) return
  decisionBusyId.value = invitation.id
  const scope = captureScope()
  try {
    const { data } = await api.post('/walls/invitations/' + encodeURIComponent(String(invitation.id)) + '/' + decision, {}, wallConfig(scope.id))
    if (!scopeStillCurrent(scope)) return
    incomingInvitations.value = incomingInvitations.value.filter(row => row.id !== invitation.id)
    const message = data?.message || (decision === 'accept' ? '已接受站内邀请。' : '已拒绝站内邀请。')
    setFeedback(message)
    toast.success(message)
    emit('updated', data?.wall || settingsWall.value)
    await refreshIncoming(scope)
  } catch (error) {
    if (scopeStillCurrent(scope)) reportError(error, decision === 'accept' ? '接受站内邀请失败' : '拒绝站内邀请失败')
  } finally { decisionBusyId.value = null }
}
function inviteStatusLabel(invite) {
  return ({ active: '有效', expired: '已过期', exhausted: '次数已用完', invalidated: '已撤销' })[invite.status] || (invite.active ? '有效' : '不可用')
}
function remainingUses(invite) {
  if (invite.remaining_uses === null || invite.max_uses === null) return '不限'
  if (Number.isFinite(Number(invite.remaining_uses))) return String(invite.remaining_uses)
  return Number.isFinite(Number(invite.max_uses)) ? String(Math.max(0, Number(invite.max_uses) - Number(invite.use_count || 0))) : '—'
}
function formatDate(value) {
  if (!value) return '永久'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}
function codeCanBeRevoked(invite) {
  return invite.can_invalidate === true || (invite.can_invalidate == null && Number(invite.creator_id) === Number(userStore.user?.id))
}
function stationStatusLabel(status) {
  return ({ pending: '待接受', accepted: '已接受', declined: '已拒绝', invalidated: '已失效' })[status] || '状态未知'
}
</script>

<template>
  <section class="wall-settings" :aria-busy="loading || undefined">
    <header class="panel-heading">
      <div>
        <p class="eyebrow">校园墙管理</p>
        <h2>可视性与邀请</h2>
        <p class="intro">设置墙的发现方式、加入审批与邀请权限，并管理邀请码和站内邀请。</p>
      </div>
      <button v-if="wallId" type="button" class="btn btn-secondary refresh-button" :disabled="loading" @click="loadScope">
        <LoadingIndicator v-if="loading" :size="18" decorative />{{ loading ? '加载中…' : '重新加载' }}
      </button>
    </header>

    <p v-if="feedback" class="feedback" :class="'feedback-' + feedbackType" role="status" aria-live="polite">{{ feedback }}</p>
    <LoadingState v-if="loading" label="正在加载校园墙设置与邀请…" :size="28" />
    <div v-if="settingsError" class="notice notice-error" role="alert">
      <strong>设置暂不可用</strong>
      <p>{{ settingsError }}</p>
    </div>

    <template v-if="hasLoadedSettings">
      <section class="settings-card" aria-labelledby="wall-basics-title">
        <div class="section-heading">
          <div>
            <h3 id="wall-basics-title">校园墙可视性</h3>
            <p>决定其他人如何发现这面墙，以及加入时是否需要审批。</p>
          </div>
          <span v-if="canManageSettings" class="permission-badge">可编辑</span>
          <span v-else class="permission-badge muted">只读</span>
        </div>

        <form @submit.prevent="saveBaseSettings">
          <fieldset class="visibility-options" :disabled="!canManageSettings || baseSaving">
            <legend>选择可视范围</legend>
            <label v-for="option in visibilityOptions" :key="option.value" class="visibility-option" :class="{ selected: baseForm.visibility === option.value }">
              <input v-model="baseForm.visibility" type="radio" :name="inviteGroupId" :value="option.value" />
              <span class="radio-copy">
                <span class="option-title">{{ option.label }}</span>
                <span class="option-description">{{ option.description }}</span>
              </span>
            </label>
          </fieldset>

          <div v-if="baseForm.visibility === 'hidden'" class="notice notice-warning hidden-warning">
            <strong>隐藏模式会限制普通访问</strong>
            <p>这面墙不会出现在发现或搜索中，而且隐藏墙不能生成新的邀请码。请确认你仍可通过管理入口返回此设置页。</p>
            <label v-if="hiddenTransition && canManageSettings" class="confirm-hidden">
              <input v-model="hiddenConfirmed" type="checkbox" />
              <span>我了解隐藏后果，并确认要隐藏这面墙。</span>
            </label>
          </div>

          <div class="field-block">
            <label :for="idPrefix + '-description'">墙介绍</label>
            <textarea :id="idPrefix + '-description'" v-model="baseForm.description" rows="3" maxlength="500" :disabled="!canManageSettings || baseSaving" :aria-describedby="idPrefix + '-description-help'" />
            <p :id="idPrefix + '-description-help'" class="field-help">最多 500 字。{{ baseForm.description.length }} / 500</p>
          </div>

          <label class="check-row">
            <input v-model="baseForm.require_join_approval" type="checkbox" :disabled="!canManageSettings || baseSaving" />
            <span><strong>新成员加入需要审批</strong><small>关闭后，符合墙可视性规则的加入请求将自动通过。</small></span>
          </label>

          <div v-if="canManageSettings" class="form-actions">
            <button type="button" class="btn btn-secondary" :disabled="!baseDirty || baseSaving" @click="resetBaseForm">重置</button>
            <button type="submit" class="btn btn-primary" :disabled="!canSaveBase"><LoadingIndicator v-if="baseSaving" :size="18" decorative />{{ baseSaving ? '保存中…' : '保存可视性设置' }}</button>
          </div>
          <p v-else class="read-only-note">你可以查看当前设置；只有具备墙设置权限的管理者才能修改。</p>
        </form>
      </section>

      <section class="settings-card" aria-labelledby="invite-policy-title">
        <div class="section-heading">
          <div>
            <h3 id="invite-policy-title">邀请码权限</h3>
            <p>控制哪些成员可以生成邀请码。邀请码创建者始终可以撤销自己创建的代码。</p>
          </div>
          <span v-if="canManagePolicy" class="permission-badge">{{ isOwner ? '墙主可管理' : '策略管理者' }}</span>
          <span v-else class="permission-badge muted">只读</span>
        </div>
        <form @submit.prevent="saveInvitePolicy">
          <div class="field-block">
            <label :for="idPrefix + '-invite-permission'">谁可以创建邀请码</label>
            <WallSelect :id="idPrefix + '-invite-permission'" v-model="policyForm.invite_permission" :options="invitePermissionOptions" :disabled="!canManagePolicy || policySaving" />
            <p class="field-help">{{ policyForm.invite_permission === 'all_members' ? '所有有效成员都可创建邀请码。' : policyForm.invite_permission === 'managers' ? '只有墙主和被指定的邀请管理者可创建邀请码。' : '只有墙主可以创建邀请码。' }}</p>
          </div>

          <div v-if="isOwner && canManagePolicy" class="field-block manager-picker">
            <label :for="idPrefix + '-invite-managers'">指定邀请管理者</label>
            <p class="field-help">仅墙主可以更改此名单。点击选项可逐个选择或取消；也可使用方向键移动、空格键切换选择。</p>
            <WallSelect :id="idPrefix + '-invite-managers'" v-model="policyForm.invite_manager_ids" multiple placeholder="选择邀请管理者" :options="managerCandidates.map(candidate => ({ value: candidate.id, label: candidate.label + (candidate.username ? '（' + candidate.username + '）' : '') }))" :disabled="policySaving || managersLoading" :aria-describedby="idPrefix + '-manager-help'" />
            <p :id="idPrefix + '-manager-help'" class="field-help"><LoadingIndicator v-if="managersLoading" :size="18" decorative />{{ managersLoading ? '正在加载有效成员…' : managerCandidates.length ? '已选择 ' + policyForm.invite_manager_ids.length + ' 位管理者。' : '暂无可选的有效成员。' }}</p>
            <p v-if="managersError" class="inline-error" role="alert">{{ managersError }} <button type="button" class="text-button" @click="loadManagerCandidates()">重试</button></p>
          </div>
          <div v-else-if="canManagePolicy && !isOwner" class="notice notice-info">
            <strong>策略管理者权限</strong>
            <p>你可以将邀请码权限设为“所有成员”，但不能更改墙主指定的邀请管理者名单。</p>
          </div>

          <div v-if="canManagePolicy" class="form-actions">
            <button type="button" class="btn btn-secondary" :disabled="!policyDirty || policySaving" @click="resetPolicyForm">重置</button>
            <button type="submit" class="btn btn-primary" :disabled="!canSavePolicy"><LoadingIndicator v-if="policySaving" :size="18" decorative />{{ policySaving ? '保存中…' : '保存邀请权限' }}</button>
          </div>
          <p v-else class="read-only-note">你可以查看当前邀请规则；只有墙主或指定的策略管理者才能更改。</p>
        </form>
      </section>
    </template>

    <section class="settings-card invite-card" aria-labelledby="codes-title">
      <div class="section-heading">
        <div>
          <h3 id="codes-title">邀请码</h3>
          <p>邀请码可分享给准备加入校园墙的人；创建者或有管理权限的人可以撤销。</p>
        </div>
        <button type="button" class="btn btn-secondary" :disabled="loading" @click="refreshCodes()">刷新列表</button>
      </div>
      <dl v-if="inviteStatistics" class="invite-metrics">
        <div>
          <dt>{{ inviteStatistics.statistics_complete ? '总使用人数' : '已记录人数' }}</dt>
          <dd>{{ formatCount(inviteStatistics.statistics_complete ? inviteStatistics.used_users : inviteStatistics.tracked_users) }} <small>人</small></dd>
        </div>
        <div>
          <dt>成功使用次数</dt>
          <dd>{{ formatCount(inviteStatistics.use_count) }} <small>次</small></dd>
        </div>
        <div>
          <dt>有效码</dt>
          <dd>{{ formatCount(inviteStatistics.active_invites) }} <small>个</small></dd>
        </div>
      </dl>
      <p v-if="inviteStatistics" class="field-help invite-statistics-note">
        人数按当前权限可见的全部邀请码去重统计。<template v-if="!inviteStatistics.statistics_complete">部分旧码的历史人数不完整，仅显示已记录人数；成功使用次数包含历史使用。</template>
      </p>
      <p v-else-if="wallId && !loading && !invitesError" class="field-help invite-statistics-note">使用统计暂不可用，请刷新重试。</p>
      <div v-if="canGenerateInvites" class="create-invite-form">
        <div class="field-block invite-duration-field">
          <label :for="idPrefix + '-duration'">有效期限</label>
          <WallSelect :id="idPrefix + '-duration'" v-model="codeDuration" :options="inviteDurations" :disabled="creatingCode" :aria-describedby="idPrefix + '-duration-help'" />
        </div>
        <div class="field-block invite-limit-field">
          <label :for="maxUsesId">使用上限</label>
          <div class="usage-limit-controls">
            <div class="number-field">
              <input :id="maxUsesId" v-model="maxUses" type="number" min="1" max="1000000" step="1" inputmode="numeric" :disabled="creatingCode || maxUsesUnlimited" :aria-describedby="idPrefix + '-max-uses-help'" />
              <span>次</span>
            </div>
            <label class="check-row compact-check" :for="idPrefix + '-unlimited'">
              <input :id="idPrefix + '-unlimited'" v-model="maxUsesUnlimited" type="checkbox" :disabled="creatingCode" :aria-describedby="idPrefix + '-max-uses-help'" />
              <span>不限</span>
            </label>
          </div>
        </div>
        <button type="button" class="btn btn-primary create-button" :disabled="creatingCode || (!maxUsesUnlimited && (!Number.isSafeInteger(Number(maxUses)) || Number(maxUses) < 1))" @click="createCode"><LoadingIndicator v-if="creatingCode" :size="18" decorative />{{ creatingCode ? '生成中…' : '生成邀请码' }}</button>
        <p :id="idPrefix + '-duration-help'" class="field-help invite-duration-help">从生成时开始计算有效期。</p>
        <p :id="idPrefix + '-max-uses-help'" class="field-help invite-limit-help">{{ maxUsesUnlimited ? '不限制成功加入次数。' : '每次成功加入消耗 1 次，失败或已是成员不计次。' }}</p>
      </div>
      <p v-else-if="hasLoadedSettings && !canGenerateInvites" class="read-only-note">当前邀请码规则不允许你创建邀请码。若你是代码创建者，仍可撤销自己创建且尚可撤销的代码。</p>
      <p v-if="invitesError" class="inline-error" role="alert">{{ invitesError }} <button type="button" class="text-button" @click="refreshCodes()">重试</button></p>
      <p v-if="!loading && !inviteRows.length && !invitesError" class="empty-note">还没有可显示的邀请码。</p>
      <ul v-if="inviteRows.length" class="invite-list">
        <li v-for="invite in inviteRows" :key="invite.id" class="invite-row">
          <div class="invite-code-area">
            <code class="invite-code" :aria-label="'邀请码 ' + invite.code">{{ invite.code }}</code>
            <button type="button" class="btn btn-small btn-secondary" :disabled="!invite.code" :aria-label="'复制邀请码 ' + invite.code" @click="copyCode(invite.code)">复制</button>
          </div>
          <div class="invite-details">
            <span class="status-pill" :class="'status-' + (invite.status || (invite.active ? 'active' : 'invalidated'))">{{ inviteStatusLabel(invite) }}</span>
            <span>创建者：{{ invite.creator_name || (Number(invite.creator_id) === Number(userStore.user?.id) ? '我' : '成员') }}</span>
            <span>到期：{{ formatDate(invite.expires_at) }}</span>
            <span>{{ inviteUsageLabel(invite) }}</span>
            <span v-if="invite.statistics_complete === false" class="invite-history-note">历史人数不完整</span>
            <span>剩余：{{ remainingUses(invite) }} 次</span>
          </div>
          <div v-if="codeCanBeRevoked(invite) && invite.status === 'active'" class="revoke-area">
            <template v-if="pendingRevokeId === invite.id">
              <span class="confirm-revoke-text">撤销后无法继续使用，确定吗？</span>
              <button type="button" class="btn btn-small btn-danger" :disabled="revokeBusyId != null" @click="revokeCode(invite)"><LoadingIndicator v-if="revokeBusyId === invite.id" :size="18" decorative />{{ revokeBusyId === invite.id ? '撤销中…' : '确认撤销' }}</button>
              <button type="button" class="btn btn-small btn-secondary" :disabled="revokeBusyId != null" @click="pendingRevokeId = null">取消</button>
            </template>
            <button v-else type="button" class="btn btn-small btn-danger-outline" :disabled="revokeBusyId != null" @click="pendingRevokeId = invite.id">撤销</button>
          </div>
        </li>
      </ul>
    </section>

    <section class="settings-card station-card" aria-labelledby="station-title">
      <div class="section-heading">
        <div>
          <h3 id="station-title">站内邀请</h3>
          <p>直接邀请一位用户加入这面墙。请填写对方的准确用户名，不会展示用户搜索结果。</p>
        </div>
      </div>
      <form v-if="canGenerateInvites" class="station-form" @submit.prevent="sendStationInvitation">
        <div class="field-block grow-field">
          <label :for="usernameId">对方用户名</label>
          <input :id="usernameId" v-model="stationUsername" type="text" maxlength="64" autocomplete="off" :disabled="sendingStation" placeholder="输入准确用户名" />
        </div>
        <button type="submit" class="btn btn-primary" :disabled="sendingStation || !stationUsername.trim()"><LoadingIndicator v-if="sendingStation" :size="18" decorative />{{ sendingStation ? '发送中…' : '发送邀请' }}</button>
      </form>
      <p v-else-if="hasLoadedSettings" class="read-only-note">当前规则下你不能发送新的站内邀请。</p>
      <p v-if="stationError" class="inline-error" role="alert">{{ stationError }} <button type="button" class="text-button" @click="refreshIncoming()">重试</button></p>

      <div v-if="visibleIncomingInvitations.length" class="station-list-group">
        <h4>收到的本墙邀请</h4>
        <ul class="station-list">
          <li v-for="invitation in visibleIncomingInvitations" :key="'received-' + invitation.id" class="station-row">
            <div class="station-copy">
              <strong>{{ invitation.issuer_nickname || '校园墙成员' }} 邀请你加入 {{ invitation.wall_name || settingsWall?.name || '这面墙' }}</strong>
              <span>{{ formatDate(invitation.created_at) }} · {{ stationStatusLabel(invitation.status) }}</span>
            </div>
            <div v-if="invitation.status === 'pending'" class="station-actions">
              <button type="button" class="btn btn-small btn-primary" :disabled="decisionBusyId != null" @click="decideInvitation(invitation, 'accept')"><LoadingIndicator v-if="decisionBusyId === invitation.id" :size="18" decorative />{{ decisionBusyId === invitation.id ? '处理中…' : '接受' }}</button>
              <button type="button" class="btn btn-small btn-secondary" :disabled="decisionBusyId != null" @click="decideInvitation(invitation, 'decline')">拒绝</button>
            </div>
          </li>
        </ul>
      </div>
      <div v-if="canGenerateInvites" class="station-list-group">
        <h4>已发送的站内邀请</h4>
        <p v-if="!sentInvitations.length" class="empty-note">还没有发送过站内邀请。</p>
        <ul v-else class="station-list">
          <li v-for="invitation in sentInvitations" :key="'sent-' + invitation.id" class="station-row">
            <div class="station-copy">
              <strong>{{ invitation.recipient_nickname || '受邀成员' }}{{ invitation.status === 'pending' ? '（待回应）' : '' }}</strong>
              <span>{{ formatDate(invitation.created_at) }} · {{ stationStatusLabel(invitation.status) }}</span>
            </div>
          </li>
        </ul>
      </div>
      <p v-if="!visibleIncomingInvitations.length && !canGenerateInvites && !stationError" class="empty-note">没有待处理的本墙站内邀请。</p>
    </section>
  </section>
</template>

<style scoped>
.wall-settings { display: grid; gap: var(--space-4); color: var(--text-primary); }
.panel-heading, .section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: var(--space-3); }
.panel-heading { padding: var(--space-2) 0 var(--space-1); }
.eyebrow { margin: 0 0 var(--space-1); color: var(--text-link); font-size: var(--font-sm); font-weight: 700; letter-spacing: .04em; }
h2, h3, h4, p { margin-top: 0; }
h2 { margin-bottom: var(--space-2); font-size: var(--font-xl); }
h3 { margin-bottom: var(--space-1); font-size: var(--font-lg); }
h4 { margin: 0 0 var(--space-2); font-size: var(--font-base); }
.intro, .section-heading p, .field-help, .read-only-note, .empty-note { color: var(--text-muted); font-size: var(--font-sm); line-height: var(--leading-normal); }
.intro, .section-heading p { margin-bottom: 0; }
.refresh-button { flex: none; }
.settings-card { min-width: 0; padding: var(--space-4); border: 1px solid var(--border); border-radius: var(--radius-lg); background: var(--surface-card); }
.section-heading { margin-bottom: var(--space-4); }
.section-heading > div { min-width: 0; }
.permission-badge, .status-pill { display: inline-flex; flex: none; align-items: center; min-height: 26px; padding: 3px 10px; border: 1px solid var(--border-accent); border-radius: var(--radius-pill); color: var(--text-link); background: color-mix(in srgb, var(--accent-1) 9%, transparent); font-size: var(--font-xs); font-weight: 700; }
.permission-badge.muted { color: var(--text-muted); background: var(--bg-card); border-color: var(--border); }
.visibility-options { display: grid; gap: var(--space-2); margin: 0 0 var(--space-4); padding: 0; border: 0; }
.visibility-options legend { margin-bottom: var(--space-2); font-size: var(--font-base); font-weight: 700; }
.visibility-option { display: flex; align-items: flex-start; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-card); cursor: pointer; transition: border-color var(--motion-fast), background var(--motion-fast); }
.visibility-option.selected { border-color: color-mix(in srgb, var(--accent-1) 30%, var(--border)); background: color-mix(in srgb, var(--accent-1) 5%, var(--surface-card)); }
.visibility-options:disabled .visibility-option { cursor: default; }
.visibility-option input, .check-row input, .confirm-hidden input { flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--accent-1); }
.visibility-option input[type="radio"] { appearance: none; -webkit-appearance: none; position: relative; box-sizing: border-box; padding: 0; border: 1px solid var(--control-border); border-radius: 50%; background: var(--bg-input); box-shadow: none; }
.visibility-option input[type="radio"]:checked { border-color: color-mix(in srgb, var(--accent-1) 60%, var(--control-border)); background: var(--bg-input); box-shadow: none; }
.visibility-option input[type="radio"]:checked::after { content: ''; position: absolute; display: block; top: 50%; left: 50%; width: 6px; height: 6px; margin: 0; border-radius: 50%; background: var(--accent-1); transform: translate(-50%, -50%); }
.visibility-option input[type="radio"]:focus-visible { outline: 2px solid var(--text-link); outline-offset: 3px; }
.radio-copy { display: grid; gap: 3px; }
.option-title { font-weight: 700; }
.option-description { color: var(--text-muted); font-size: var(--font-sm); line-height: var(--leading-normal); }
.field-block { display: grid; gap: var(--space-2); margin: 0 0 var(--space-4); }
.field-block > label, .field-label { font-size: var(--font-sm); font-weight: 700; }
.field-block input:not([type="checkbox"]), .field-block textarea, .field-block .wall-select, .station-form input, .number-field input { width: 100%; min-height: 42px; padding: var(--space-2) var(--space-3); border: 1px solid var(--control-border); border-radius: var(--radius-sm); color: var(--text-primary); background: var(--bg-input); font: inherit; }
.field-block textarea { min-height: 88px; resize: vertical; }
.field-block input:focus-visible, .field-block textarea:focus-visible, .field-block .wall-select:focus-visible, .station-form input:focus-visible, .number-field input:focus-visible, button:focus-visible { outline: 3px solid var(--text-link); outline-offset: 2px; }
.field-help { margin: 0; }
.check-row { display: flex; align-items: flex-start; gap: var(--space-3); margin-bottom: var(--space-4); cursor: pointer; }
.check-row span { display: grid; gap: 2px; }
.check-row strong { font-size: var(--font-sm); }
.check-row small { color: var(--text-muted); font-size: var(--font-xs); line-height: var(--leading-normal); }
.form-actions, .station-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-4); }
.read-only-note { margin: var(--space-3) 0 0; }
.notice { margin: var(--space-3) 0 var(--space-4); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-card); }
.notice strong { display: block; margin-bottom: var(--space-1); font-size: var(--font-sm); }
.notice p { margin: 0; color: var(--text-secondary); font-size: var(--font-sm); line-height: var(--leading-normal); }
.notice-warning { border-color: color-mix(in srgb, var(--warning) 55%, var(--border)); background: color-mix(in srgb, var(--warning) 8%, var(--surface-card)); }
.notice-warning strong { color: var(--warning); }
.notice-error { border-color: color-mix(in srgb, var(--danger) 55%, var(--border)); background: color-mix(in srgb, var(--danger) 8%, var(--surface-card)); }
.notice-error strong { color: var(--danger); }
.notice-info { border-color: var(--border-accent); }
.confirm-hidden { display: flex; align-items: flex-start; gap: var(--space-2); margin-top: var(--space-3); font-size: var(--font-sm); font-weight: 700; cursor: pointer; }
.inline-error { margin: var(--space-2) 0; color: var(--danger); font-size: var(--font-sm); }
.text-button { padding: 0; border: 0; color: var(--text-link); background: transparent; text-decoration: underline; cursor: pointer; font: inherit; }
.feedback { margin: 0; padding: var(--space-3); border: 1px solid var(--border-accent); border-radius: var(--radius-sm); color: var(--text-link); background: var(--bg-card); font-size: var(--font-sm); }
.feedback-error { border-color: color-mix(in srgb, var(--danger) 55%, var(--border)); color: var(--danger); }
.invite-metrics { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: var(--space-3); margin: 0 0 var(--space-2); }
.invite-metrics > div { min-width: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-sm); background: color-mix(in srgb, var(--accent-1) 4%, var(--bg-card)); }
.invite-metrics dt { color: var(--text-muted); font-size: var(--font-xs); }
.invite-metrics dd { margin: var(--space-1) 0 0; overflow-wrap: anywhere; font-size: var(--font-lg); font-weight: 700; }
.invite-metrics small { font-size: var(--font-xs); font-weight: 400; color: var(--text-muted); }
.invite-statistics-note { margin-bottom: var(--space-3); }
.create-invite-form { display: grid; grid-template-columns: minmax(150px, 1fr) minmax(210px, 1.3fr) auto; grid-template-areas: "duration limit submit" "duration-help limit-help limit-help"; align-items: end; gap: var(--space-2) var(--space-3); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-card); }
.create-invite-form .field-block { min-width: 0; margin: 0; }
.invite-duration-field { grid-area: duration; }
.invite-limit-field { grid-area: limit; }
.invite-duration-help { grid-area: duration-help; align-self: start; }
.invite-limit-help { grid-area: limit-help; align-self: start; }
.usage-limit-controls { display: flex; align-items: center; gap: var(--space-3); min-height: 42px; }
.compact-check { flex: none; align-items: center; gap: var(--space-2); margin: 0; min-height: 42px; white-space: nowrap; }
.number-field { display: flex; flex: 1; min-width: 0; align-items: center; gap: var(--space-2); }
.number-field input { min-width: 0; }
.number-field input:disabled { opacity: .5; }
.number-field span { flex: none; color: var(--text-muted); font-size: var(--font-sm); }
.create-button { grid-area: submit; min-height: 42px; white-space: nowrap; }
.empty-note { margin: var(--space-3) 0 0; }
.invite-list, .station-list { display: grid; gap: var(--space-2); margin: var(--space-3) 0 0; padding: 0; list-style: none; }
.invite-row { display: grid; grid-template-columns: minmax(150px, .7fr) minmax(220px, 1.2fr) auto; align-items: center; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-card); }
.invite-code-area { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2); }
.invite-code { color: var(--text-primary); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: var(--font-md); font-weight: 800; letter-spacing: .08em; }
.invite-details { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); color: var(--text-muted); font-size: var(--font-xs); }
.invite-history-note { color: var(--warning); }
.status-active { color: var(--success); border-color: color-mix(in srgb, var(--success) 45%, var(--border)); background: color-mix(in srgb, var(--success) 8%, transparent); }
.status-expired, .status-exhausted, .status-invalidated { color: var(--text-muted); border-color: var(--border); background: var(--bg-card); }
.revoke-area { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: var(--space-1); }
.confirm-revoke-text { max-width: 170px; color: var(--warning); font-size: var(--font-xs); }
.station-form { display: flex; align-items: end; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-card); }
.station-form .field-block { flex: 1; margin: 0; }
.station-list-group { margin-top: var(--space-4); }
.station-row { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); padding: var(--space-3); border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--bg-card); }
.station-copy { display: grid; gap: 3px; min-width: 0; }
.station-copy strong { overflow-wrap: anywhere; font-size: var(--font-sm); }
.station-copy span { color: var(--text-muted); font-size: var(--font-xs); }
.station-actions { flex: none; margin: 0; }
.btn { display: inline-flex; align-items: center; justify-content: center; min-height: 38px; padding: var(--space-2) var(--space-3); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); cursor: pointer; font: inherit; font-size: var(--font-sm); font-weight: 700; transition: background var(--motion-fast), border-color var(--motion-fast), opacity var(--motion-fast); }
.btn:disabled { opacity: .58; cursor: not-allowed; }
.btn-primary { border-color: var(--accent-1); color: var(--bg-deep); background: var(--accent-1); }
.btn-secondary { color: var(--text-primary); background: var(--bg-card); }
.btn-secondary:hover:not(:disabled) { background: var(--bg-card-hover); }
.btn-danger { border-color: var(--danger); color: var(--bg-deep); background: var(--danger); }
.btn-danger-outline { border-color: color-mix(in srgb, var(--danger) 60%, var(--border)); color: var(--danger); background: transparent; }
.btn-small { min-height: 32px; padding: 4px 10px; font-size: var(--font-xs); }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0,0,0,0); white-space: nowrap; border: 0; }
@media (max-width: 720px) {
  .settings-card { padding: var(--space-3); }
  .create-invite-form { grid-template-columns: 1fr; grid-template-areas: "duration" "duration-help" "limit" "limit-help" "submit"; }
  .invite-limit-field, .create-button { margin-top: var(--space-2); }
  .invite-row { grid-template-columns: 1fr; align-items: start; }
  .revoke-area { justify-content: flex-start; }
}
@media (max-width: 480px) {
  .panel-heading { flex-direction: column; }
  .station-form { align-items: stretch; flex-direction: column; }
  .station-row { align-items: flex-start; flex-direction: column; }
}
</style>
