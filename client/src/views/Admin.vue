<script setup>
import LoadingState from '../components/LoadingState.vue'
import LoadingIndicator from '../components/LoadingIndicator.vue'
import { ref, watch, onMounted, onBeforeUnmount, computed, nextTick, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useUserStore } from '../stores/user'
import { useWallStore } from '../stores/wall'
import api, { getApiErrorMessage } from '../api'
import { useToast } from '../composables/useToast'
import Icon from '../components/Icon.vue'
import ConfirmModal from '../components/ConfirmModal.vue'
import WallSelect from '../components/WallSelect.vue'
import { useMarkdown } from '../composables/useMarkdown'
import { useFocusTrap } from '../composables/useFocusTrap'
import { focusIfActive } from '../utils/focus.js'

const props = defineProps({ wallMode: { type: Boolean, default: false } })
const AdminOverview = defineAsyncComponent(() => import('../components/admin/AdminOverview.vue'))
const WallSettings = defineAsyncComponent(() => import('../components/wall/WallSettings.vue'))
const userStore = useUserStore()
const wallStore = useWallStore()
const route = useRoute()
const router = useRouter()
const toast = useToast()
const { renderMarkdown, renderPlainText, truncateText } = useMarkdown()
const errorMsg = ref('')
const settingsModal = ref(null)
const permissionsModal = ref(null)
let disposed = false
let permLoadVersion = 0
let redirectTimer = null
const wipeBusy = ref(false)

// 面板可见性。一律按具体权限判断，不再看名号 ——
// 这样单独授予/收回某一项权限时，界面会跟着变。
const can = (perm) => userStore.can(perm)
const canHere = (perm) => wallStore.canHere(perm)

const currentWall = computed(() => wallStore.currentWall)
// 社区管理区：持有任一全局管理能力即可进入
const hasGlobalPanel = computed(() => !props.wallMode && (
  can('global.moderate') || can('global.dashboard') || can('global.user.manage') || can('global.report.handle') ||
  can('global.wall.approve') || can('global.wall.manage') || can('global.bug.handle') ||
  can('global.permission.manage') || can('global.db.manage') || can('global.announcement')))
// 本墙管理区：在当前墙持有任一管理能力即可
const hasWallContext = computed(() => !!wallStore.currentWallId && (
  (props.wallMode && !!currentWall.value) || canHere('wall.stats.view') || canHere('wall.member.view') || canHere('wall.announcement') ||
  canHere('wall.category') || canHere('wall.post.report') || canHere('wall.safety.report') ||
  canHere('wall.ban_log.view') || canHere('wall.edit')))

const hasGlobalOverview = computed(() => !props.wallMode && (can('global.moderate') || can('global.dashboard')))
const hasOverview = computed(() => props.wallMode
  ? !!wallStore.currentWallId && canHere('wall.stats.view')
  : hasGlobalOverview.value)
// 会话、权限或墙上下文变化时重建概览，取消旧请求并清除旧范围的数据。
const overviewContextKey = computed(() => JSON.stringify([
  props.wallMode, userStore.sessionRevision, userStore.token, userStore.user?.id, userStore.perms, wallStore.currentWallId,
]))

// 优先概览；没有统计权限时仍进入原有业务面板。
const activePanel = ref('')

// ===== 墙后台数据 =====
const wallStats = ref(null)
const wallMembers = ref([])
const pendingMembers = ref([])
const announcements = ref([])
const annForm = ref({ title: '', content: '', is_pinned: false, delete_at: '', is_markdown: true, scope: 'wall' })
const annLoading = ref(false)
const showMdPreview = ref(false)
const mdTextarea = ref(null)
const categories = ref([])
const postReports = ref([])
const postReportStatusFilter = ref('')

// ===== 全局后台数据 =====
const gStats = ref(null)
const users = ref([])
const userFilter = ref({ role: '', status: '', q: '' })
const wallApps = ref([])
const allWalls = ref([])
const allWallsPanel = ref(null)
let allWallsLoadVersion = 0
const showWallDeletion = ref(false)
const wallDeletionModal = ref(null)
const wallDeletionTarget = ref(null)
const wallDeletionPreview = ref(null)
const wallDeletionResultWarnings = ref([])
const WALL_DELETION_COUNTS = [
  { key: 'members', label: '墙成员关系' }, { key: 'wall_applications', label: '建墙申请记录' },
  { key: 'ban_logs', label: '本墙封禁日志' }, { key: 'posts', label: '帖子' },
  { key: 'comments', label: '评论' }, { key: 'likes', label: '点赞记录' },
  { key: 'bookmarks', label: '收藏记录' }, { key: 'messages', label: '关联消息' },
  { key: 'announcements', label: '本墙公告' }, { key: 'votes', label: '投票' },
  { key: 'vote_options', label: '投票选项' }, { key: 'vote_records', label: '投票记录' },
  { key: 'reports', label: '安全举报' }, { key: 'post_reports', label: '帖子举报' },
  { key: 'user_reports', label: '用户举报' }, { key: 'user_permissions', label: '本墙权限覆盖' },
  { key: 'attachments', label: '待核对附件引用' }, { key: 'deletable_attachments', label: '可安全清理附件' },
  { key: 'retained_attachments', label: '保留附件（不删除）' },
]
const wallDeletionLoading = ref(false)
const wallDeletionBusy = ref(false)
const wallDeletionError = ref('')
const wallDeletionName = ref('')
const wallDeletionPassword = ref('')
const wallDeletionAcknowledged = ref(false)
let wallDeletionVersion = 0
let wallDeletionController = null
useFocusTrap(() => showWallDeletion.value, wallDeletionModal, closeWallDeletion)
const canDeleteWall = computed(() => can('global.wall.manage') && !!wallDeletionPreview.value &&
  !wallDeletionLoading.value && !wallDeletionBusy.value && wallDeletionAcknowledged.value &&
  wallDeletionName.value === wallDeletionPreview.value.wall.name && !!wallDeletionPassword.value)
const wallDeletionContextKey = computed(() => JSON.stringify([userStore.sessionRevision, userStore.token, can('global.wall.manage')]))
const userReports = ref([])
const userReportStatusFilter = ref('')
const safetyReports = ref([])
const safetyStatusFilter = ref('')

// 用户设置弹窗
const showSettings = ref(false)
useFocusTrap(() => showSettings.value, settingsModal, () => { showSettings.value = false })
const settingsUser = ref(null)
const settingsForm = ref({ role: 'user', ban_duration: 0, ban_reason: '', ban_level: 'login' })

// 页面内弹窗替代 confirm/prompt
const showRemoveConfirm = ref(false)
const showTransferConfirm = ref(false)
const showDeleteAnnConfirm = ref(false)
const showDeleteCategoryConfirm = ref(false)
const showDeleteUserConfirm = ref(false)
const showBanWallConfirm = ref(false)
const showUnbanConfirm = ref(false)
const confirmTarget = ref(null)
const banDuration = ref('1440')
const banReason = ref('')
const safetyNote = ref('')
const reportFeedback = ref('')
const showSafetyNote = ref(false)
const showReportFeedback = ref(false)
const showWarnConfirm = ref(false)
const warnText = ref('')
const showBanReportConfirm = ref(false)
const banReportDuration = ref('1440')

// Bug 反馈
const bugReports = ref([])
const bugReportsLoading = ref(false)
const bugBusy = ref(new Set())
function reportImages(value) {
  try {
    const list = Array.isArray(value) ? value : JSON.parse(value || '[]')
    return Array.isArray(list) ? list.filter(url => typeof url === 'string' && url.startsWith('/uploads/') && !url.includes(String.fromCharCode(92))).slice(0, 9) : []
  } catch { return [] }
}

async function loadBugReports() {
  bugReportsLoading.value = true
  try {
    const res = await api.get('/bug-reports/admin')
    bugReports.value = (res.data || []).map(report => ({ ...report, _status: report.status, _reply: '' }))
  } catch { errorMsg.value = '加载 Bug 反馈失败' }
  bugReportsLoading.value = false
}

async function updateBugReportStatus(id, status, reply) {
  if (bugBusy.value.has(id)) return
  bugBusy.value.add(id)
  try {
    const body = { status }
    if (reply) body.reply = reply
    await api.put(`/bug-reports/${id}/status`, body)
    loadBugReports()
    toast.success('已更新')
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
  finally { bugBusy.value.delete(id) }
}

const wallRoleLabel = (r) => ({ owner: '墙主', admin: '校园墙管理员', tree_hole: '树洞志愿者', member: '成员' })[r] || r
const globalRoleLabel = (r) => ({ super_admin: '超级管理员', admin: '全局管理员', user: '普通用户' })[r] || r
const reportStatusLabel = (s) => ({ pending: '待处理', processing: '处理中', resolved: '已处理', rejected: '已驳回' })[s] || s

// ===== 数据库管理（仅 global.db.manage 权限可见） =====
const dbStatus = ref(null)
const dbBackups = ref([])
const dbBackupsLoading = ref(false)

// 删库三步闸：生成验证码 → 服务端强制 10 秒冷却 → 输码执行（执行前自动 pre-wipe 备份）
const wipeStep = ref(0) // 0 未开始 / 1 已生成验证码
const wipeCode = ref('')
const wipeInput = ref('')
const wipeCountdown = ref(0)
let wipeTimer = null

// IP 白名单
const wlMode = ref('off')
const wlEntries = ref([])
const wlNewEntry = ref('')
const wlEnvEntries = ref([])
const wlMyIp = ref('')
const showDeleteBackupConfirm = ref(false)
const backupTarget = ref(null)

function fmtSize(n) {
  if (n >= 1073741824) return (n / 1073741824).toFixed(2) + ' GB'
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB'
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB'
  return n + ' B'
}

async function loadDbOps() {
  loadDbStatus(); loadBackups(); loadWhitelist()
}
async function loadDbStatus() {
  try { dbStatus.value = (await api.get('/admin/db/status')).data }
  catch (e) { toast.error(e.response?.data?.error || '数据库状态加载失败') }
}
async function loadBackups() {
  dbBackupsLoading.value = true
  try { dbBackups.value = (await api.get('/admin/db/backups')).data.backups || [] }
  catch (e) { toast.error(e.response?.data?.error || '备份列表加载失败') }
  dbBackupsLoading.value = false
}
async function makeBackup() {
  try {
    const r = await api.post('/admin/db/backup')
    toast.success(r.data.message || '备份完成')
    loadBackups(); loadDbStatus()
  } catch (e) { toast.error(e.response?.data?.error || '备份失败') }
}
function askDeleteBackup(name) {
  backupTarget.value = name
  showDeleteBackupConfirm.value = true
}
async function doDeleteBackup() {
  try {
    await api.delete(`/admin/db/backups/${encodeURIComponent(backupTarget.value)}`)
    toast.success('备份已删除')
    loadBackups(); loadDbStatus()
  } catch (e) { toast.error(e.response?.data?.error || '删除失败') }
}
async function downloadBackup(name) {
  try {
    const res = await api.get(`/admin/db/backups/${encodeURIComponent(name)}/download`, { responseType: 'blob' })
    const url = URL.createObjectURL(res.data)
    const a = document.createElement('a')
    a.href = url; a.download = name; a.click()
    URL.revokeObjectURL(url)
  } catch (e) { toast.error('下载失败') }
}

async function wipePrepare() {
  if (wipeBusy.value || disposed) return
  wipeBusy.value = true
  try {
    const r = await api.post('/admin/db/wipe/prepare')
    if (disposed) return
    wipeCode.value = r.data.code
    wipeStep.value = 1
    wipeInput.value = ''
    wipeCountdown.value = r.data.wait_seconds || 10
    clearInterval(wipeTimer)
    wipeTimer = setInterval(() => {
      wipeCountdown.value--
      if (wipeCountdown.value <= 0) clearInterval(wipeTimer)
    }, 1000)
    toast.success('验证码已生成，等待 10 秒冷却后可执行')
  } catch (e) { toast.error(e.response?.data?.error || '生成验证码失败') }
  finally { wipeBusy.value = false }
}
async function wipeExecute() {
  if (wipeBusy.value || wipeCountdown.value > 0 || !wipeCode.value || disposed) return
  if (wipeInput.value.trim().toUpperCase() !== wipeCode.value) {
    toast.error('验证码不正确')
    return
  }
  wipeBusy.value = true
  try {
    const r = await api.post('/admin/db/wipe/execute', { code: wipeInput.value.trim() })
    clearInterval(wipeTimer)
    toast.success(r.data.message || '数据库已清空')
    wipeStep.value = 0; wipeCode.value = ''; wipeInput.value = ''
    // 删库后当前账号已不存在，token 失效 —— 回到首页触发重新登录/初始化
    if (!disposed) redirectTimer = setTimeout(() => { location.href = '/' }, 1500)
  } catch (e) {
    if (disposed) return
    const remain = e.response?.data?.error?.match(/等待 (\d+) 秒/)
    if (remain) {
      wipeCountdown.value = parseInt(remain[1])
      clearInterval(wipeTimer)
      wipeTimer = setInterval(() => {
        wipeCountdown.value--
        if (wipeCountdown.value <= 0) clearInterval(wipeTimer)
      }, 1000)
    }
    toast.error(e.response?.data?.error || '执行失败')
  } finally { wipeBusy.value = false }
}

async function loadWhitelist() {
  try {
    const r = (await api.get('/admin/db/whitelist')).data
    wlMode.value = r.mode || 'off'
    wlEntries.value = r.entries || []
    wlEnvEntries.value = r.env_entries || []
    wlMyIp.value = r.current_ip || ''
  } catch (e) { toast.error(e.response?.data?.error || '白名单加载失败') }
}
function addWlEntry() {
  const v = wlNewEntry.value.trim()
  if (!v) return
  if (!/^[0-9a-fA-F.:*]{1,45}$/.test(v)) { toast.error('条目只能包含 IP 字符与 * 通配符'); return }
  if (wlEntries.value.includes(v)) { toast.error('条目已存在'); return }
  wlEntries.value.push(v)
  wlNewEntry.value = ''
}
function removeWlEntry(i) { wlEntries.value.splice(i, 1) }
async function saveWhitelist() {
  try {
    const r = await api.put('/admin/db/whitelist', { mode: wlMode.value, entries: wlEntries.value })
    toast.success(r.data.message || '白名单已更新')
  } catch (e) { toast.error(e.response?.data?.error || '保存失败') }
}

// ========== 墙后台 ==========
async function loadWallStats() {
  const wallId = wallStore.currentWallId
  try {
    const res = await api.get('/admin/wall/stats')
    if (!disposed && wallId === wallStore.currentWallId) wallStats.value = res.data
  }
  catch (e) { errorMsg.value = '加载墙统计失败: ' + (e.response?.data?.error || e.message) }
}
async function loadMembers() {
  const wallId = wallStore.currentWallId
  try {
    const all = (await api.get('/walls/' + wallId + '/members')).data
    if (disposed || wallId !== wallStore.currentWallId) return
    // 被墙内封禁的成员仍要留在列表里，否则管理员无从解封
    wallMembers.value = all.filter(m => m.status === 'active' || m.status === 'banned')
    pendingMembers.value = all.filter(m => m.status === 'pending')
  } catch (e) { errorMsg.value = '加载成员失败: ' + (e.response?.data?.error || e.message) }
}
async function approveMember(uid, ok) {
  try {
    await api.post(`/walls/${wallStore.currentWallId}/members/${uid}/${ok ? 'approve' : 'reject'}`)
    loadMembers()
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}
async function setMemberRole(uid, wall_role) {
  try {
    await api.put(`/walls/${wallStore.currentWallId}/members/${uid}/role`, { wall_role })
    loadMembers()
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}
async function removeMember(uid) {
  confirmTarget.value = uid
  showRemoveConfirm.value = true
}

async function doRemoveMember() {
  try {
    await api.post(`/walls/${wallStore.currentWallId}/members/${confirmTarget.value}/remove`)
    loadMembers()
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
  confirmTarget.value = null
}

// 墙内封禁：只影响当前校园墙，对方在其它墙不受影响
async function banMember(m) {
  confirmTarget.value = m
  banDuration.value = '1440'
  banReason.value = ''
  showBanWallConfirm.value = true
}

async function doBanMember() {
  const m = confirmTarget.value
  if (!m) return
  const duration = Number(banDuration.value)
  if (!String(banDuration.value).trim() || !Number.isSafeInteger(duration) || duration < 0 || duration > 525600) { toast.error('时长必须是 0–525600 的整数分钟，0 表示永久'); return }
  const reason = banReason.value.trim()
  if (!reason || reason.length > 1000) { toast.error('请填写 1–1000 字的封禁原因'); return }
  try {
    const res = await api.post(`/walls/${wallStore.currentWallId}/members/${m.user_id}/ban`, {
      duration, reason,
    })
    toast.success(res.data.message || '已封禁')
    loadMembers()
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
  confirmTarget.value = null
}

async function unbanMember(m) {
  confirmTarget.value = m
  showUnbanConfirm.value = true
}

async function doUnbanMember() {
  const m = confirmTarget.value
  if (!m) return
  try {
    const res = await api.post(`/walls/${wallStore.currentWallId}/members/${m.user_id}/unban`)
    toast.success(res.data.message || '已解除封禁')
    loadMembers()
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
  confirmTarget.value = null
}

// ===== 封禁日志 =====
const banLogs = ref([])
const banLogsLoading = ref(false)
let banLogsVersion = 0
async function loadBanLogs() {
  const version = ++banLogsVersion
  const context = overviewContextKey.value
  const wallId = wallStore.currentWallId
  banLogsLoading.value = true
  try {
    const path = props.wallMode ? `/walls/${wallId}/ban-logs` : '/admin/ban-logs'
    const { data } = await api.get(path)
    if (!disposed && version === banLogsVersion && context === overviewContextKey.value) banLogs.value = data
  } catch (e) {
    if (!disposed && version === banLogsVersion && context === overviewContextKey.value) errorMsg.value = getApiErrorMessage(e, '加载封禁日志失败')
  } finally {
    if (!disposed && version === banLogsVersion) banLogsLoading.value = false
  }
}
async function transferOwner(uid) {
  confirmTarget.value = uid
  showTransferConfirm.value = true
}

async function doTransferOwner() {
  try {
    await api.put(`/walls/${wallStore.currentWallId}/transfer-owner`, { new_owner_id: confirmTarget.value })
    await wallStore.fetchMyWalls()
    loadMembers()
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
  confirmTarget.value = null
}

async function loadAnnouncements() {
  const wallId = wallStore.currentWallId
  const context = overviewContextKey.value
  if (!props.wallMode && (!wallId || !canHere('wall.announcement'))) { announcements.value = []; return }
  try {
    const res = await api.get('/admin/wall/announcements', { headers: { 'X-Wall-Id': String(wallId) } })
    if (!disposed && context === overviewContextKey.value) {
      announcements.value = res.data.filter(announcement => props.wallMode ? announcement.scope !== 'global' : announcement.scope === 'global')
    }
  }
  catch (e) { if (!disposed && context === overviewContextKey.value) errorMsg.value = '加载公告失败' }
}
async function publishAnnouncement() {
  if (annLoading.value) return
  if (!annForm.value.title.trim() || !annForm.value.content.trim()) { toast.error('请填写标题和内容'); return }
  annLoading.value = true
  try {
    const scope = props.wallMode ? 'wall' : 'global'
    const path = props.wallMode ? '/admin/wall/announcements' : '/admin/announcements'
    const res = await api.post(path, { ...annForm.value, scope }, props.wallMode ? { headers: { 'X-Wall-Id': String(wallStore.currentWallId) } } : undefined)
    toast.success(res.data?.message || '公告已发布')
    // 保留作用域选择，连发多条时不用每次重选
    annForm.value = { title: '', content: '', is_pinned: false, delete_at: '', is_markdown: true, scope: annForm.value.scope }
    loadAnnouncements()
  } catch (e) { toast.error(e.response?.data?.error || '发布失败') }
  finally { annLoading.value = false }
}
async function deleteAnnouncement(id) {
  confirmTarget.value = id
  showDeleteAnnConfirm.value = true
}

async function doDeleteAnnouncement() {
  try {
    const base = props.wallMode ? '/admin/wall/announcements' : '/admin/announcements'
    await api.delete(`${base}/${confirmTarget.value}`)
    loadAnnouncements()
  }
  catch { toast.error('删除失败') }
  confirmTarget.value = null
}
function insertMd(before, after) {
  const el = mdTextarea.value
  if (!el) { annForm.value.content += before + after; return }
  const start = el.selectionStart, end = el.selectionEnd
  const selected = annForm.value.content.substring(start, end)
  annForm.value.content = annForm.value.content.substring(0, start) + before + selected + after + annForm.value.content.substring(end)
  nextTick(() => { el.focus(); el.selectionStart = start + before.length; el.selectionEnd = start + before.length + selected.length })
}
function renderAnn(content, isMarkdown = true) {
  return isMarkdown ? renderMarkdown(content) : renderPlainText(content)
}
const renderedAnnPreview = computed(() => renderAnn(
  annForm.value.content || (annForm.value.is_markdown ? '*暂无内容*' : '暂无内容'),
  annForm.value.is_markdown,
))

async function loadCategories() {
  const wallId = wallStore.currentWallId
  try {
    const res = await api.get('/admin/wall/categories')
    if (!disposed && wallId === wallStore.currentWallId) categories.value = res.data
  }
  catch { categories.value = [] }
}
async function deleteCategory(name) {
  confirmTarget.value = name
  showDeleteCategoryConfirm.value = true
}

async function doDeleteCategory() {
  const name = confirmTarget.value
  try { const r = await api.delete('/admin/wall/categories/' + encodeURIComponent(name)); toast.success(r.data.message); loadCategories() }
  catch (e) { toast.error(e.response?.data?.error || '删除失败') }
  confirmTarget.value = null
}

async function loadPostReports() {
  const wallId = wallStore.currentWallId
  try {
    const params = postReportStatusFilter.value ? `?status=${postReportStatusFilter.value}` : ''
    const res = await api.get('/admin/wall/post-reports' + params)
    if (!disposed && wallId === wallStore.currentWallId) postReports.value = res.data
  } catch { errorMsg.value = '加载帖子举报失败' }
}
async function reviewPostReport(id, action) {
  try { const r = await api.put(`/admin/wall/post-reports/${id}/review`, { action }); toast.success(r.data.message); loadPostReports() }
  catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}

// 本墙安全举报（校园霸凌等）
async function loadSafetyReports() {
  const wallId = wallStore.currentWallId
  try {
    const params = new URLSearchParams({ wall_id: wallStore.currentWallId })
    if (safetyStatusFilter.value) params.set('status', safetyStatusFilter.value)
    const res = await api.get('/reports?' + params.toString())
    if (!disposed && wallId === wallStore.currentWallId) safetyReports.value = res.data.reports
  } catch { errorMsg.value = '加载举报失败' }
}
async function updateSafetyStatus(report, status) {
  // 终态不允许再操作
  if (['resolved', 'rejected'].includes(report.status)) return
  safetyNote.value = ''
  showSafetyNote.value = true
  confirmTarget.value = { report, status }
}

async function doUpdateSafetyStatus() {
  if (!confirmTarget.value) return
  const { report, status } = confirmTarget.value
  try { await api.put(`/reports/${report.id}/status`, { status, status_note: safetyNote.value }); loadSafetyReports() }
  catch (e) { toast.error(e.response?.data?.error || '更新失败') }
  confirmTarget.value = null
}

// ========== 全局后台 ==========
async function loadGlobalStats() {
  try { gStats.value = (await api.get('/admin/stats')).data }
  catch (e) { errorMsg.value = '加载统计失败: ' + (e.response?.data?.error || e.message) }
}
async function loadUsers() {
  try {
    const p = new URLSearchParams()
    if (userFilter.value.role) p.set('role', userFilter.value.role)
    if (userFilter.value.status) p.set('status', userFilter.value.status)
    if (userFilter.value.q) p.set('q', userFilter.value.q)
    users.value = (await api.get('/admin/users?' + p.toString())).data.users
  } catch (e) { errorMsg.value = '加载用户失败: ' + (e.response?.data?.error || e.message) }
}
function openSettings(u) { settingsUser.value = u; settingsForm.value = { role: u.role, ban_duration: 0, ban_reason: '', ban_level: 'login' }; showSettings.value = true }
async function saveSettings() {
  try {
    await api.put(`/admin/users/${settingsUser.value.id}/assign-role`, { role: settingsForm.value.role })
    showSettings.value = false; loadUsers()
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}
async function banFromModal() {
  const reason = (settingsForm.value.ban_reason || '').trim()
  if (!reason) { toast.error('请填写封禁原因，它会通过站内信告知对方'); return }
  try {
    const res = await api.put(`/admin/users/${settingsUser.value.id}/ban`, {
      banned: true,
      duration: parseInt(settingsForm.value.ban_duration) || 0,
      reason,
      ban_level: settingsForm.value.ban_level || 'login',
    })
    showSettings.value = false; loadUsers(); toast.success(res.data.message || '已封禁')
  } catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}
async function unbanUser(id) {
  try { await api.put(`/admin/users/${id}/ban`, { banned: false }); loadUsers() }
  catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}
async function deleteUser(id) {
  confirmTarget.value = id
  showDeleteUserConfirm.value = true
}

async function doDeleteUser() {
  try { await api.delete(`/admin/users/${confirmTarget.value}`); loadUsers() }
  catch (e) { toast.error(e.response?.data?.error || '操作失败') }
  confirmTarget.value = null
}

async function loadWallApps() {
  try { wallApps.value = (await api.get('/walls/admin/applications')).data }
  catch { errorMsg.value = '加载建墙申请失败' }
}
async function reviewWallApp(id, action) {
  try { const r = await api.put(`/walls/admin/applications/${id}/review`, { action }); toast.success(r.data.message); loadWallApps() }
  catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}
async function loadAllWalls() {
  if (!can('global.wall.manage')) return
  const version = ++allWallsLoadVersion
  const context = wallDeletionContextKey.value
  try {
    const res = await api.get('/walls/admin/all')
    if (!disposed && version === allWallsLoadVersion && context === wallDeletionContextKey.value && can('global.wall.manage')) allWalls.value = res.data
  } catch {
    if (!disposed && version === allWallsLoadVersion && context === wallDeletionContextKey.value) errorMsg.value = '加载墙列表失败'
  }
}
function validWallDeletionPreview(data, id) {
  return data?.can_delete === true && data.wall?.id === id && typeof data.wall.name === 'string' && !!data.wall.name &&
    WALL_DELETION_COUNTS.every(item => Number.isSafeInteger(data.counts?.[item.key]) && data.counts[item.key] >= 0) &&
    Array.isArray(data.warnings) && data.warnings.every(warning => typeof warning === 'string')
}
function resetWallDeletion() {
  wallDeletionVersion++
  wallDeletionController?.abort()
  wallDeletionController = null
  showWallDeletion.value = false
  wallDeletionTarget.value = null
  wallDeletionPreview.value = null
  wallDeletionLoading.value = false
  wallDeletionName.value = ''
  wallDeletionPassword.value = ''
  wallDeletionAcknowledged.value = false
  wallDeletionError.value = ''
}
function closeWallDeletion() {
  if (!wallDeletionBusy.value) resetWallDeletion()
}
function openWallDeletion(wall) {
  if (!can('global.wall.manage') || wallDeletionBusy.value || !Number.isSafeInteger(wall?.id) || wall.id <= 0) return
  resetWallDeletion()
  wallDeletionTarget.value = { id: wall.id, name: wall.name }
  showWallDeletion.value = true
  loadWallDeletionPreview()
}
async function loadWallDeletionPreview() {
  const target = wallDeletionTarget.value
  if (!target || !showWallDeletion.value || !can('global.wall.manage') || wallDeletionBusy.value || wallDeletionLoading.value) return
  const version = ++wallDeletionVersion
  const context = wallDeletionContextKey.value
  const controller = new AbortController()
  wallDeletionController = controller
  wallDeletionLoading.value = true
  wallDeletionError.value = ''
  wallDeletionPreview.value = null
  wallDeletionName.value = ''
  wallDeletionPassword.value = ''
  wallDeletionAcknowledged.value = false
  try {
    const { data } = await api.get(`/walls/admin/${target.id}/deletion-preview`, { signal: controller.signal })
    if (disposed || version !== wallDeletionVersion || context !== wallDeletionContextKey.value || !showWallDeletion.value) return
    if (!validWallDeletionPreview(data, target.id)) throw new Error('删除影响预览格式无效，请刷新后重试')
    wallDeletionPreview.value = data
  } catch (error) {
    if (!disposed && version === wallDeletionVersion && context === wallDeletionContextKey.value && !controller.signal.aborted) {
      wallDeletionError.value = getApiErrorMessage(error, error.message || '加载删除影响失败，请重试')
    }
  } finally {
    if (version === wallDeletionVersion) {
      wallDeletionLoading.value = false
      wallDeletionController = null
    }
  }
}
async function doDeleteWall() {
  if (!canDeleteWall.value) return
  const id = wallDeletionPreview.value.wall.id
  const session = JSON.stringify([userStore.sessionRevision, userStore.token])
  const sameSession = () => session === JSON.stringify([userStore.sessionRevision, userStore.token])
  wallDeletionBusy.value = true
  wallDeletionError.value = ''
  let deleted = false
  try {
    const { data } = await api.delete(`/walls/admin/${id}`, { data: { confirm_name: wallDeletionName.value, password: wallDeletionPassword.value } })
    deleted = true
    if (!sameSession()) return
    const resultWarnings = Array.isArray(data?.warnings) ? data.warnings.filter(warning => typeof warning === 'string') : []
    const restoreAllWalls = !disposed && wallStore.currentWallId === id
    if (!disposed) {
      allWallsLoadVersion++
      allWalls.value = allWalls.value.filter(wall => wall.id !== id)
      resetWallDeletion()
    }
    // Store the result before changing currentWallId: App's cacheScope may synchronously
    // invalidate this Admin instance when the deleted wall was selected. If it was already
    // disposed by navigation, still clear account state but do not request later focus theft.
    wallStore.removeDeletedWall(id, { warnings: resultWarnings, focusAllWalls: restoreAllWalls })
    if (!disposed) {
      wallDeletionResultWarnings.value = resultWarnings
      toast.success('校园墙已永久删除')
    }
    // These store-owned refreshes remain safe after unmount and self-guard against session changes.
    const refreshes = await Promise.allSettled([wallStore.fetchMyWalls(), userStore.fetchPermissions()])
    if (disposed || !sameSession()) return
    if (wallStore.loadError || refreshes.some(result => result.status === 'rejected')) toast.warning('校园墙已删除，列表刷新失败，请重新加载页面')
    if (can('global.wall.manage')) await loadAllWalls()
    if (!canOpenPanel(activePanel.value)) openDefaultPanel()
    await nextTick()
    if (!disposed && sameSession() && activePanel.value === 'allWalls') focusIfActive(allWallsPanel.value)
  } catch (error) {
    if (!disposed && sameSession()) {
      if (deleted) toast.warning('校园墙已删除，请重新加载页面以刷新管理状态')
      else if (!error?.response || error.response.status === 408 || error.response.status >= 500) {
        // A lost response (including a gateway error) cannot prove that DELETE
        // did not commit. Require fresh server state and a new confirmation.
        wallDeletionPreview.value = null
        wallDeletionName.value = ''
        wallDeletionAcknowledged.value = false
        wallDeletionError.value = '未能确认删除结果，服务端可能已经完成删除。请先刷新影响预览或管理列表核实状态，不要直接重试删除。'
      } else wallDeletionError.value = getApiErrorMessage(error, '删除失败，请检查信息后重试')
    }
  } finally {
    wallDeletionPassword.value = ''
    if (!disposed) wallDeletionBusy.value = false
  }
}
watch(wallDeletionContextKey, () => {
  resetWallDeletion()
  allWallsLoadVersion++
  allWalls.value = []
  wallDeletionResultWarnings.value = []
  if (activePanel.value === 'allWalls') {
    if (can('global.wall.manage')) loadAllWalls()
    else openDefaultPanel()
  }
}, { flush: 'sync' })
async function toggleWallStatus(w) {
  const status = w.status === 'active' ? 'disabled' : 'active'
  try { await api.put(`/walls/admin/${w.id}/status`, { status }); loadAllWalls() }
  catch (e) { toast.error(e.response?.data?.error || '操作失败') }
}

async function loadUserReports() {
  try {
    const params = userReportStatusFilter.value ? `?status=${userReportStatusFilter.value}` : ''
    userReports.value = (await api.get('/admin/user-reports' + params)).data
  } catch { errorMsg.value = '加载用户举报失败' }
}
async function reviewUserReport(id, action) {
  confirmTarget.value = { id, action }
  reportFeedback.value = ''
  if (action === 'warn') {
    warnText.value = ''
    showWarnConfirm.value = true
    return
  }
  if (action === 'ban') {
    banReportDuration.value = '1440'
    showBanReportConfirm.value = true
    return
  }
  showReportFeedback.value = true
}

async function doReviewUserReport() {
  const target = confirmTarget.value
  if (!target || !Number.isSafeInteger(Number(target.id)) || Number(target.id) <= 0 || !['warn', 'ban', 'permanent_ban', 'reject'].includes(target.action)) return
  const { id, action } = target
  const body = { action }
  if (action === 'warn') {
    if (!warnText.value.trim()) { toast.error('请输入警告内容'); return }
    body.warning_text = warnText.value.trim()
  }
  if (action === 'ban') {
    const duration = Number(banReportDuration.value)
    if (!String(banReportDuration.value).trim() || !Number.isSafeInteger(duration) || duration <= 0 || duration > 525600) { toast.error('时长必须是 1–525600 的整数分钟，永久封号请使用“永久封号”'); return }
    body.duration = duration
  }
  body.feedback = reportFeedback.value
  try { const r = await api.put(`/admin/user-reports/${id}/review`, body); toast.success(r.data.message); loadUserReports() }
  catch (e) { toast.error(e.response?.data?.error || '操作失败') }
  confirmTarget.value = null
}

// 面板 → 数据加载器。提到外面是为了让 ?panel= 深链能校验面板名，
// 免得白名单和这里的键各写一份、以后加面板时漏改。

// ===== 权限编辑 =====
//
// 名号（角色）只带出一组默认权限，这里可以在其上逐条加减：
//   继承   —— 跟着名号走，不写任何覆盖
//   强制授予 —— 写一条 grant
//   强制拒绝 —— 写一条 deny
// 保存时只提交与「继承」不同的项，因此以后调整名号的默认集会自动对所有人生效。
const showPerms = ref(false)
useFocusTrap(() => showPerms.value, permissionsModal, () => { showPerms.value = false })
const permUser = ref(null)
const permCatalog = ref(null)       // { permissions, globalRolePerms, wallRolePerms }
const permScope = ref(0)            // 0 = 全局；>0 = 指定墙
const permData = ref(null)          // { effective, inherited, overrides, wall_role }
const permChoice = ref({})          // perm -> 'inherit' | 'grant' | 'deny'
const permLoading = ref(false)
const permSaving = ref(false)

const permFilter = ref('')
const permOnlyChanged = ref(false)
const permExpanded = ref({})       // group -> 是否展开，默认全收起

// 当前作用域下应当出现的全部权限（不受搜索/筛选影响）。
// 保存时必须用这个而不是过滤后的列表 —— 否则筛选状态下点保存，
// 被隐藏但已经改过的项不会被提交，用户会以为改了其实没改。
const permsInScope = computed(() => {
  const cat = permCatalog.value?.permissions || {}
  return Object.entries(cat)
    .filter(([, meta]) => permScope.value === 0 || meta.scope === 'wall')
    .map(([key, meta]) => ({ key, ...meta }))
})

const changedCount = computed(() =>
  permsInScope.value.filter(i => choiceOf(i.key) !== 'inherit').length)

// 分组 + 搜索 + 「只看已修改」筛选后的展示结构
const permGroups = computed(() => {
  const kw = permFilter.value.trim().toLowerCase()
  const map = new Map()
  for (const item of permsInScope.value) {
    const changed = choiceOf(item.key) !== 'inherit'
    if (permOnlyChanged.value && !changed) continue
    if (kw && !item.label.toLowerCase().includes(kw) && !item.key.toLowerCase().includes(kw)) continue
    if (!map.has(item.group)) map.set(item.group, { name: item.group, items: [], changed: 0 })
    const g = map.get(item.group)
    g.items.push(item)
    if (changed) g.changed++
  }
  return [...map.values()]
})

const toggleGroup = (name) => { permExpanded.value = { ...permExpanded.value, [name]: !permExpanded.value[name] } }
// 搜索/只看已修改时自动展开，否则筛出来的东西藏在收起的分组里等于没筛
const isGroupOpen = (name) => !!permExpanded.value[name] || !!permFilter.value.trim() || permOnlyChanged.value

function resetAllPerms() {
  permChoice.value = {}
}

// 某条权限在「不加任何覆盖」时是否成立 —— 用来给「继承」标注实际效果
const isInherited = (perm) => !!permData.value?.inherited?.includes(perm)

async function openPerms(u) {
  permUser.value = u
  permScope.value = 0
  permFilter.value = ''
  permOnlyChanged.value = false
  permExpanded.value = {}
  showPerms.value = true
  if (!permCatalog.value) {
    try { permCatalog.value = (await api.get('/permissions/catalog')).data } catch { toast.error('加载权限目录失败') }
  }
  await loadPermData()
}

async function loadPermData() {
  if (!permUser.value) return
  const version = ++permLoadVersion
  const userId = permUser.value.id
  const scope = permScope.value
  permLoading.value = true
  permData.value = null
  try {
    const res = await api.get(`/permissions/user/${userId}`, { params: { wall_id: scope } })
    if (disposed || version !== permLoadVersion) return
    permData.value = res.data
    // 用已有的覆盖项还原三态，其余为「继承」
    const choice = {}
    for (const o of res.data.overrides || []) choice[o.perm] = o.effect
    permChoice.value = choice
  } catch (e) {
    if (disposed || version !== permLoadVersion) return
    toast.error(e.response?.data?.error || '加载权限失败')
    permData.value = null
  } finally { if (!disposed && version === permLoadVersion) permLoading.value = false }
}

function setPermChoice(perm, value) {
  const next = { ...permChoice.value }
  if (value === 'inherit') delete next[perm]
  else next[perm] = value
  permChoice.value = next
}
const choiceOf = (perm) => permChoice.value[perm] || 'inherit'

async function savePerms() {
  if (!permUser.value || permLoading.value || permSaving.value || !permData.value) return
  permSaving.value = true
  try {
    // 提交本作用域下的全部权限：现在选了什么就是什么，
    // 没选的显式发 'inherit'，这样取消勾选也能把旧覆盖删掉。
    const changes = {}
    for (const item of permsInScope.value) changes[item.key] = choiceOf(item.key)
    const res = await api.put(`/permissions/user/${permUser.value.id}`, { wall_id: permScope.value, changes })
    if (res.data.rejected?.length) {
      toast.warning(`${res.data.rejected.length} 条未生效：${res.data.rejected[0].reason}`)
    } else {
      toast.success('权限已更新')
    }
    // 改的是自己就要刷新本地权限，否则界面还停在旧的可见性上
    if (permUser.value.id === userStore.user?.id) await userStore.fetchPermissions()
    await loadPermData()
  } catch (e) { toast.error(e.response?.data?.error || '保存失败') }
  finally { permSaving.value = false }
}

// ===== 墙资料编辑 =====
const wallForm = ref({ description: '', require_join_approval: true })
const wallFormSaving = ref(false)

// 没改动就禁用保存/重置，避免误点出一次无意义的写请求
const wallFormDirty = computed(() => {
  const w = currentWall.value
  if (!w) return false
  return (wallForm.value.description || '') !== (w.description || '')
    || wallForm.value.require_join_approval !== (w.require_join_approval !== 0)
})

function resetWallForm() {
  wallForm.value = {
    description: currentWall.value?.description || '',
    require_join_approval: currentWall.value?.require_join_approval !== 0,
  }
}

async function saveWallInfo() {
  if (wallFormSaving.value) return
  wallFormSaving.value = true
  try {
    await api.put(`/walls/${wallStore.currentWallId}`, {
      description: wallForm.value.description,
      require_join_approval: wallForm.value.require_join_approval,
    })
    await wallStore.fetchMyWalls()
    toast.success('校园墙资料已更新')
  } catch (e) { toast.error(e.response?.data?.error || '保存失败') }
  finally { wallFormSaving.value = false }
}

const PANEL_LOADERS = {
  wallStats: () => { if (canHere('wall.stats.view')) loadWallStats(); resetWallForm() },
  members: loadMembers,
  announcements: loadAnnouncements,
  globalAnnouncements: loadAnnouncements,
  categories: loadCategories,
  postReports: loadPostReports,
  safetyReports: loadSafetyReports,
  wallSettings: () => {},
  gStats: loadGlobalStats,
  users: loadUsers,
  wallApps: loadWallApps,
  allWalls: loadAllWalls,
  userReports: loadUserReports,
  banLogs: loadBanLogs,
  bugReports: loadBugReports,
  dbops: loadDbOps,
}

const PANEL_PERMISSIONS = {
  overview: [],
  wallStats: ['wall', 'wall.stats.view'], wallSettings: ['wall', 'wall.edit'], members: ['wall', 'wall.member.view'],
  announcements: ['wall', 'wall.announcement'], categories: ['wall', 'wall.category'],
  postReports: ['wall', 'wall.post.report'], safetyReports: ['wall', 'wall.safety.report'],
  gStats: ['global', 'global.moderate'], users: ['global', 'global.user.manage'],
  wallApps: ['global', 'global.wall.approve'], allWalls: ['global', 'global.wall.manage'],
  userReports: ['global', 'global.report.handle'], banLogs: ['global', 'global.moderate'],
  globalAnnouncements: ['global', 'global.announcement'],
  bugReports: ['global', 'global.bug.handle'], dbops: ['global', 'global.db.manage'],
}
const WALL_PANEL_KEYS = new Set(['wallStats', 'wallSettings', 'members', 'announcements', 'categories', 'postReports', 'safetyReports', 'banLogs'])
function canOpenWallPanel(panel, id = wallStore.currentWallId) {
  if (!id || !WALL_PANEL_KEYS.has(panel)) return false
  const permitted = permission => id === wallStore.currentWallId ? canHere(permission) : userStore.canInWall(permission, id)
  if (panel === 'wallSettings') return id === wallStore.currentWallId && !!currentWall.value
  if (panel === 'wallStats') return permitted('wall.stats.view') || permitted('wall.edit')
  if (panel === 'banLogs') return permitted('wall.ban_log.view')
  if (panel === 'safetyReports') return permitted('wall.safety.report') || can('global.safety.handle')
  return permitted(PANEL_PERMISSIONS[panel][1])
}
function canOpenPanel(panel) {
  if (panel === 'overview') return hasOverview.value
  if (props.wallMode) return canOpenWallPanel(panel)
  const rule = Object.prototype.hasOwnProperty.call(PANEL_PERMISSIONS, panel) ? PANEL_PERMISSIONS[panel] : null
  return !!rule && rule[0] === 'global' && can(rule[1])
}
function navigateToWallPanel(panel, replace = false) {
  const target = { path: '/wall/manage', query: { ...route.query, panel } }
  const navigation = replace ? router.replace(target) : router.push(target)
  Promise.resolve(navigation).catch(() => { if (!disposed) errorMsg.value = '无法打开校园墙管理，请重试' })
}
function overviewTodoPanel(todo) {
  const panels = { members: 'members', wall_applications: 'wallApps', post_reports: 'postReports', safety_reports: 'safetyReports', user_reports: 'userReports', bug_reports: 'bugReports' }
  const panel = Object.prototype.hasOwnProperty.call(panels, todo?.key) ? panels[todo.key] : ''
  const rule = PANEL_PERMISSIONS[panel]
  if (!rule) return ''
  if (rule[0] === 'global') return canOpenPanel(panel) ? panel : ''
  const wallId = Number(todo.wall_id)
  if (!Number.isSafeInteger(wallId) || wallId <= 0) return ''
  const available = wallId === wallStore.currentWallId || wallStore.myWalls.some(wall => wall.id === wallId && (!wall.member_status || wall.member_status === 'active'))
  return available && canOpenWallPanel(panel, wallId) ? panel : ''
}
function openOverviewTodo(todo) {
  const panel = overviewTodoPanel(todo)
  if (!panel) return
  if (PANEL_PERMISSIONS[panel][0] === 'wall') {
    if (Number(todo.wall_id) !== wallStore.currentWallId && !wallStore.setCurrentWall(Number(todo.wall_id))) return
    if (!props.wallMode) { navigateToWallPanel(panel); return }
  }
  switchPanel(panel)
}
function switchPanel(panel, syncRoute = true) {
  if (!canOpenPanel(panel)) return
  activePanel.value = panel
  errorMsg.value = ''
  PANEL_LOADERS[panel]?.()
  if (syncRoute && route.query.panel !== panel) {
    Promise.resolve(router.replace({ query: { ...route.query, panel } })).catch(() => {})
  }
}
function openDefaultPanel() {
  const wanted = typeof route.query.panel === 'string' ? route.query.panel : ''
  // 保留全局日志链接；其余旧的本墙面板链接进入独立的校园墙管理页。
  if (!props.wallMode && ((WALL_PANEL_KEYS.has(wanted) && wanted !== 'banLogs') || wanted === 'wallBanLogs')) {
    activePanel.value = ''
    navigateToWallPanel(wanted === 'wallBanLogs' ? 'banLogs' : wanted, true)
    return
  }
  const panel = canOpenPanel(wanted) ? wanted : Object.keys(PANEL_PERMISSIONS).find(canOpenPanel)
  if (panel && activePanel.value !== panel) switchPanel(panel, false)
  else if (!panel) activePanel.value = ''
}
watch(() => route.query.panel, openDefaultPanel)
async function refreshWallSettings() {
  const id = wallStore.currentWallId
  const revision = userStore.sessionRevision
  await Promise.all([wallStore.fetchMyWalls(), userStore.fetchPermissions()])
  if (!disposed && revision === userStore.sessionRevision && id === wallStore.currentWallId) resetWallForm()
}
function restoreWallDeletionResult() {
  const deletion = props.wallMode ? null : wallStore.consumeLastWallDeletion?.()
  if (!deletion) { openDefaultPanel(); return }
  wallDeletionResultWarnings.value = deletion.warnings
  if (!deletion.focusAllWalls || !canOpenPanel('allWalls')) { openDefaultPanel(); return }
  const session = JSON.stringify([userStore.sessionRevision, userStore.token, userStore.user?.id])
  switchPanel('allWalls')
  nextTick(() => {
    if (!disposed && session === JSON.stringify([userStore.sessionRevision, userStore.token, userStore.user?.id]) && activePanel.value === 'allWalls') {
      focusIfActive(allWallsPanel.value)
    }
  })
}
watch(overviewContextKey, () => {
  if (activePanel.value && !canOpenPanel(activePanel.value)) openDefaultPanel()
}, { flush: 'sync' })
watch(() => wallStore.currentWallId, () => {
  wallStats.value = null
  wallMembers.value = []; pendingMembers.value = []; announcements.value = []
  categories.value = []; postReports.value = []; safetyReports.value = []; banLogs.value = []
  banLogsVersion++
  banLogsLoading.value = false
  annForm.value.scope = props.wallMode ? 'wall' : 'global'
  confirmTarget.value = null
  showRemoveConfirm.value = false; showTransferConfirm.value = false
  showBanWallConfirm.value = false; showUnbanConfirm.value = false
  showDeleteAnnConfirm.value = false; showDeleteCategoryConfirm.value = false
  showSafetyNote.value = false; showPerms.value = false
  // 切墙只重载当前面板；路由由用户操作决定，避免覆盖概览待办正在发起的跳转。
  if (canOpenPanel(activePanel.value)) switchPanel(activePanel.value, false)
  else openDefaultPanel()
})
onMounted(restoreWallDeletionResult)
onBeforeUnmount(() => {
  disposed = true
  resetWallDeletion()
  allWallsLoadVersion++
  banLogsVersion++
  permLoadVersion++
  clearInterval(wipeTimer)
  clearTimeout(redirectTimer)
})
</script>

<template>
  <div class="admin-page" :class="{ 'wall-admin-page': props.wallMode }">
    <h2>{{ props.wallMode ? '校园墙管理' : '管理后台' }}</h2>
    <p v-if="props.wallMode && currentWall" class="wall-admin-context text-muted">{{ currentWall.name }} · 仅管理当前校园墙</p>
    <p v-if="!props.wallMode && !hasGlobalPanel && currentWall" class="wall-admin-migration glass">本墙管理已迁移至独立面板。<router-link to="/wall/manage">前往校园墙管理</router-link></p>
    <div v-if="errorMsg" class="error-banner" role="alert"><Icon name="alert" :size="16" />{{ errorMsg }}</div>

    <div v-if="hasWallContext || hasGlobalPanel" class="admin-layout">
      <!-- 左侧栏 -->
      <aside class="admin-sidebar glass">
        <div v-if="hasOverview" class="side-group">
          <div class="side-group-title">数据总览</div>
          <button class="side-item" :class="{ active: activePanel === 'overview' }" :aria-current="activePanel === 'overview' ? 'page' : undefined" @click="switchPanel('overview')"><Icon name="chart" :size="16" />管理概览</button>
        </div>
        <template v-if="props.wallMode && hasWallContext">
          <div class="side-group">
            <div class="side-group-title">本墙管理</div>
            <button class="side-item" :class="{ active: activePanel === 'wallSettings' }" :aria-current="activePanel === 'wallSettings' ? 'page' : undefined" @click="switchPanel('wallSettings')">可视性与邀请</button>
            <button v-if="canHere('wall.stats.view') || canHere('wall.edit')" class="side-item" :class="{ active: activePanel === 'wallStats' }" @click="switchPanel('wallStats')">本墙概况</button>
            <button v-if="canHere('wall.member.view')" class="side-item" :class="{ active: activePanel === 'members' }" @click="switchPanel('members')">
              成员管理 <span v-if="pendingMembers.length" class="badge">{{ pendingMembers.length }}</span>
            </button>
            <button v-if="canHere('wall.announcement')" class="side-item" :class="{ active: activePanel === 'announcements' }" @click="switchPanel('announcements')">公告管理</button>
            <button v-if="canHere('wall.category')" class="side-item" :class="{ active: activePanel === 'categories' }" @click="switchPanel('categories')">分类管理</button>
            <button v-if="canHere('wall.post.report')" class="side-item" :class="{ active: activePanel === 'postReports' }" @click="switchPanel('postReports')">帖子举报</button>
            <button v-if="canHere('wall.safety.report') || can('global.safety.handle')" class="side-item" :class="{ active: activePanel === 'safetyReports' }" @click="switchPanel('safetyReports')">安全举报</button>
            <button v-if="canHere('wall.ban_log.view')" class="side-item" :class="{ active: activePanel === 'banLogs' }" @click="switchPanel('banLogs')">本墙封禁日志</button>
          </div>
        </template>
        <div v-if="!props.wallMode && currentWall" class="side-group">
          <div class="side-group-title">校园墙</div>
          <router-link class="side-item" to="/wall/manage"><Icon name="school" :size="16" />校园墙管理</router-link>
        </div>
        <template v-if="hasGlobalPanel">
          <div class="side-group">
            <div class="side-group-title">社区管理</div>
            <button v-if="can('global.announcement')" class="side-item" :class="{ active: activePanel === 'globalAnnouncements' }" @click="switchPanel('globalAnnouncements')">全站公告</button>
            <button v-if="can('global.moderate')" class="side-item" :class="{ active: activePanel === 'gStats' }" @click="switchPanel('gStats')">全局统计</button>
            <button v-if="can('global.user.manage')" class="side-item" :class="{ active: activePanel === 'users' }" @click="switchPanel('users')">全局用户</button>
            <button v-if="can('global.report.handle')" class="side-item" :class="{ active: activePanel === 'userReports' }" @click="switchPanel('userReports')">用户举报</button>
            <button v-if="can('global.moderate')" class="side-item" :class="{ active: activePanel === 'banLogs' }" @click="switchPanel('banLogs')">封禁日志</button>
            <button v-if="can('global.wall.approve')" class="side-item" :class="{ active: activePanel === 'wallApps' }" @click="switchPanel('wallApps')">建墙申请</button>
            <button v-if="can('global.bug.handle')" class="side-item" :class="{ active: activePanel === 'bugReports' }" @click="switchPanel('bugReports')">Bug 反馈</button>
            <button v-if="can('global.wall.manage')" class="side-item" :class="{ active: activePanel === 'allWalls' }" @click="switchPanel('allWalls')">校园墙管理</button>
            <button v-if="can('global.db.manage')" class="side-item" :class="{ active: activePanel === 'dbops' }" @click="switchPanel('dbops')">数据库管理</button>
          </div>
        </template>
      </aside>

      <!-- 右侧内容面板 -->
    <div class="admin-panel" style="flex:1;min-width:0">
    <AdminOverview v-if="activePanel === 'overview' && hasOverview" :key="overviewContextKey"
      :wall-id="hasGlobalOverview ? null : wallStore.currentWallId" :wall-name="currentWall?.name || ''"
      :global-scope="hasGlobalOverview" :can-navigate="todo => !!overviewTodoPanel(todo)" @navigate="openOverviewTodo" />
    <WallSettings v-if="props.wallMode && activePanel === 'wallSettings' && currentWall" :key="overviewContextKey" :wall-id="wallStore.currentWallId" :wall="currentWall" @updated="refreshWallSettings" />
    <!-- ============ 墙概况 ============ -->
    <div v-if="props.wallMode && activePanel === 'wallStats'">
      <div v-if="wallStats && canHere('wall.stats.view')" class="stats-grid">
        <div class="stat-card glass stat-blue">
          <div class="stat-head"><span class="stat-icon"><Icon name="users" :size="20" /></span></div>
          <div class="stat-value">{{ wallStats.members.total }}</div>
          <div class="stat-label">成员总数</div>
          <div class="stat-chips">
            <span class="chip chip-warn">待审 {{ wallStats.members.pending }}</span>
            <span class="chip chip-blue">管理员 {{ wallStats.members.admins }}</span>
          </div>
        </div>
        <div class="stat-card glass stat-purple">
          <div class="stat-head"><span class="stat-icon"><Icon name="file" :size="20" /></span></div>
          <div class="stat-value">{{ wallStats.posts.total }}</div>
          <div class="stat-label">帖子总数</div>
          <div class="stat-chips">
            <span class="chip chip-purple">今日 +{{ wallStats.posts.today }}</span>
          </div>
        </div>
        <div class="stat-card glass stat-green">
          <div class="stat-head"><span class="stat-icon"><Icon name="chart" :size="20" /></span></div>
          <div class="stat-value">{{ wallStats.votes }}</div>
          <div class="stat-label">进行中投票</div>
          <div class="stat-chips"><span class="chip chip-green">活动进行时</span></div>
        </div>
        <div class="stat-card glass stat-red">
          <div class="stat-head"><span class="stat-icon"><Icon name="flag" :size="20" /></span></div>
          <div class="stat-value">{{ wallStats.pendingPostReports }}</div>
          <div class="stat-label">待处理举报</div>
          <div class="stat-chips">
            <span class="chip chip-red" :class="{ pulse: wallStats.pendingPostReports > 0 }">需关注</span>
          </div>
        </div>
      </div>

      <!-- 墙资料编辑。按 wall.edit 权限显示 —— 默认只有墙主与超管有，也可以单独授予。
           放在统计之后：这个面板叫「本墙概况」，概况是主体，设置是次要动作。 -->
      <div v-if="canHere('wall.edit')" class="glass wall-edit">
        <div class="wall-edit-head">
          <h3>校园墙资料</h3>
          <div class="wall-edit-actions">
            <button class="btn btn-sm btn-secondary" :disabled="!wallFormDirty || wallFormSaving" @click="resetWallForm">重置</button>
            <button class="btn btn-sm btn-primary" :disabled="!wallFormDirty || wallFormSaving" @click="saveWallInfo">
              <LoadingIndicator v-if="wallFormSaving" :size="18" decorative />{{ wallFormSaving ? '保存中…' : '保存' }}
            </button>
          </div>
        </div>

        <div class="wall-edit-body">
          <label class="wf-field">
            <span class="wf-label">墙介绍</span>
            <textarea v-model="wallForm.description" rows="4" maxlength="500"
                      placeholder="向成员介绍这个校园墙，会显示在首页右栏"></textarea>
            <span class="wf-count" :class="{ near: (wallForm.description || '').length > 450 }">
              {{ (wallForm.description || '').length }} / 500
            </span>
          </label>

          <label class="wf-check">
            <input type="checkbox" v-model="wallForm.require_join_approval" />
            <span>
              <span class="wf-check-title">加入需要审批</span>
              <span class="wf-check-hint">关闭后任何人都能直接成为本墙成员，不再经过审批队列</span>
            </span>
          </label>
        </div>
      </div>

    </div>

    <!-- ============ 成员管理 ============ -->
    <div v-if="props.wallMode && activePanel === 'members'">
      <div v-if="pendingMembers.length" class="section">
        <h2>待审批进墙 ({{ pendingMembers.length }})</h2>
        <div v-for="m in pendingMembers" :key="m.id" class="pending-card">
          <div><strong>{{ m.nickname || m.username }}</strong> <span class="text-muted">@{{ m.username }}</span></div>
          <div class="actions">
            <button class="btn btn-sm btn-success" @click="approveMember(m.user_id, true)">通过</button>
            <button class="btn btn-sm btn-danger" @click="approveMember(m.user_id, false)">拒绝</button>
          </div>
        </div>
      </div>
      <div class="section">
        <h2>成员 ({{ wallMembers.length }})</h2>
        <div class="user-list">
          <div v-for="m in wallMembers" :key="m.id" class="user-card glass">
            <div class="user-info">
              <strong>{{ m.nickname || m.username }}</strong>
              <span class="text-muted">@{{ m.username }}</span>
              <span class="role-tag" :class="m.wall_role">{{ wallRoleLabel(m.wall_role) }}</span>
              <span v-if="m.status === 'banned'" class="banned-tag">
                墙内封禁{{ m.wall_ban_until ? `至 ${new Date(m.wall_ban_until).toLocaleString('zh-CN')}` : '（永久）' }}
              </span>
            </div>
            <div class="actions" v-if="m.wall_role !== 'owner' && canHere('wall.member.role')">
              <WallSelect :model-value="m.wall_role" :aria-label="`设置 ${m.nickname || m.username} 的墙内角色`"
                          :options="[{ value: 'member', label: '成员' }, { value: 'tree_hole', label: '树洞志愿者' }, { value: 'admin', label: '校园墙管理员' }]"
                          @change="setMemberRole(m.user_id, $event)" />
              <button class="btn btn-sm btn-primary" @click="transferOwner(m.user_id)">设为墙主</button>
              <button v-if="m.status !== 'banned'" class="btn btn-sm btn-danger" @click="banMember(m)">禁入本墙</button>
              <button v-else class="btn btn-sm btn-success" @click="unbanMember(m)">解除封禁</button>
              <button class="btn btn-sm btn-danger" @click="removeMember(m.user_id)">移除</button>
            </div>
            <div class="actions" v-else-if="m.wall_role === 'owner'"><span class="text-muted">墙主</span></div>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 公告 ============ -->
    <div v-if="(props.wallMode && activePanel === 'announcements') || (!props.wallMode && activePanel === 'globalAnnouncements')">
      <div class="ann-form glass">
        <h3>{{ props.wallMode ? '发布公告（' + (currentWall?.name || '') + '）' : '发布全站公告' }}</h3>
        <input v-model="annForm.title" placeholder="公告标题" />
        <div class="md-editor">
          <div class="md-toolbar">
            <button class="md-btn" @click="insertMd('**','**')">B</button>
            <button class="md-btn" @click="insertMd('*','*')">I</button>
            <button class="md-btn" @click="insertMd('## ','')">H</button>
            <button class="md-btn" @click="insertMd('[',' ](url)')" title="链接" aria-label="链接"><Icon name="link" :size="14" /></button>
            <div class="md-spacer"></div>
            <button class="md-btn" :class="{ active: showMdPreview }" @click="showMdPreview = !showMdPreview">预览</button>
          </div>
          <div class="md-editor-body">
            <textarea ref="mdTextarea" v-model="annForm.content" placeholder="公告内容（支持 Markdown）..."></textarea>
            <div v-if="showMdPreview" class="md-preview markdown-body" v-html="renderedAnnPreview"></div>
          </div>
        </div>
        <div class="ann-options">
          <span class="text-muted">{{ props.wallMode ? "仅发送到当前校园墙" : "发送到所有校园墙" }}</span>
          <label><input type="checkbox" v-model="annForm.is_pinned" /> 置顶</label>
          <label><input type="checkbox" v-model="annForm.is_markdown" /> Markdown</label>
          <div class="ann-delete-at">定时删除: <input type="datetime-local" v-model="annForm.delete_at" /></div>
          <button class="btn btn-primary" :disabled="annLoading" @click="publishAnnouncement">发布</button>
        </div>
      </div>
      <div v-for="a in announcements" :key="a.id" class="ann-card glass">
        <div class="ann-header">
          <strong><Icon v-if="a.is_pinned" name="pin" :size="13" label="置顶" />{{ a.title }}</strong>
          <button class="btn btn-sm btn-danger" @click="deleteAnnouncement(a.id)">删除</button>
        </div>
        <div class="ann-body markdown-body" v-html="renderAnn(a.content, a.is_markdown)"></div>
      </div>
    </div>

    <!-- ============ 分类 ============ -->
    <div v-if="props.wallMode && activePanel === 'categories'">
      <div v-if="categories.length === 0" class="empty-state"><div class="icon"><Icon name="tag" :size="34" /></div><p>还没有自定义分类</p><p class="text-muted" style="font-size:13px">用户发帖时会自动沿用默认分类</p></div>
      <div class="user-list">
        <div v-for="c in categories" :key="c.category" class="user-card glass">
          <div class="user-info"><strong>{{ c.category }}</strong> <span class="text-muted">{{ c.count }} 帖</span></div>
          <div class="actions">
            <span v-if="['吐槽','分享','求助','讨论','其他'].includes(c.category)" class="text-muted">默认分类</span>
            <button v-else class="btn btn-sm btn-danger" @click="deleteCategory(c.category)">删除</button>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 帖子举报 ============ -->
    <div v-if="props.wallMode && activePanel === 'postReports'">
      <div class="filter-row">
        <WallSelect v-model="postReportStatusFilter" aria-label="帖子举报状态" :options="[{ value: '', label: '全部' }, { value: 'pending', label: '待处理' }, { value: 'resolved', label: '已处理' }, { value: 'rejected', label: '已驳回' }]" @change="loadPostReports" />
      </div>
      <div v-if="postReports.length === 0" class="empty-state"><div class="icon"><Icon name="flag" :size="34" /></div><p>没有待处理的帖子举报</p><p class="text-muted" style="font-size:13px">本墙内容目前没有被举报的记录</p></div>
      <div class="report-list">
        <div v-for="r in postReports" :key="r.id" class="report-card glass">
          <div class="report-header-row">
            <span>举报人: {{ r.reporter_name }}</span>
            <span class="report-status-badge" :class="r.status">{{ reportStatusLabel(r.status) }}</span>
          </div>
          <div class="report-body">
            原因: {{ r.reason }}<br>
            帖子<span v-if="r.post_category" class="post-cat-tag">{{ r.post_category }}</span>:
            {{ r.post_content === null ? '(已删除)' : truncateText(r.post_content, 140) }}
          </div>
          <!-- 「查看帖子」刻意放在 status 判断之外：已处理 / 已驳回的举报也要能回看原帖复查。
               用 post_content 而非 post_id 判断原帖是否还在 —— 查询是 LEFT JOIN posts，
               帖子删掉后 post_id 仍有值，只有 post_content 会变成 null。 -->
          <div class="report-footer-row">
            <a v-if="r.post_content !== null" class="btn btn-sm btn-secondary"
               :href="`/post/${r.post_id}`" target="_blank" rel="noopener">查看帖子</a>
            <span v-else class="text-muted">原帖已删除</span>
            <div class="actions" v-if="r.status === 'pending'">
              <button class="btn btn-sm btn-danger" @click="reviewPostReport(r.id, 'delete_post')">删帖</button>
              <button class="btn btn-sm btn-success" @click="reviewPostReport(r.id, 'resolve')">标记处理</button>
              <button class="btn btn-sm btn-secondary" @click="reviewPostReport(r.id, 'reject')">驳回</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 安全举报 ============ -->
    <div v-if="props.wallMode && activePanel === 'safetyReports'">
      <div class="filter-row">
        <WallSelect v-model="safetyStatusFilter" aria-label="安全举报状态" :options="[{ value: '', label: '全部' }, { value: 'pending', label: '待处理' }, { value: 'processing', label: '处理中' }, { value: 'resolved', label: '已处理' }, { value: 'rejected', label: '已驳回' }]" @change="loadSafetyReports" />
      </div>
      <div v-if="safetyReports.length === 0" class="empty-state"><div class="icon"><Icon name="alert" :size="34" /></div><p>没有安全举报</p><p class="text-muted" style="font-size:13px">校园霸凌等安全举报会优先出现在这里</p></div>
      <div class="report-list">
        <div v-for="r in safetyReports" :key="r.id" class="report-card glass">
          <div class="report-header-row">
            <span><span class="report-code">{{ r.tracking_code }}</span><span class="report-type-tag">{{ r.report_types }}</span></span>
            <span class="report-status-badge" :class="r.status">{{ reportStatusLabel(r.status) }}</span>
          </div>
          <div class="report-body">{{ r.content }}</div>
          <div v-if="reportImages(r.images).length" class="bug-report-images">
            <a v-for="(image, i) in reportImages(r.images)" :key="image" :href="image" target="_blank" rel="noopener noreferrer" :aria-label="'在新标签页查看举报证据 ' + (i + 1)">
              <img :src="image" :alt="'举报证据 ' + (i + 1)" class="bug-thumb" loading="lazy" referrerpolicy="no-referrer" />
            </a>
          </div>
          <div v-if="r.status_note" class="status-note-display">
            <span class="text-muted">备注: {{ r.status_note }}</span>
          </div>
          <div class="report-footer-row">
            <span class="text-muted">举报人: {{ r.reporter_name || '匿名' }}</span>
            <div class="actions" v-if="r.status === 'pending'">
              <button class="btn btn-sm btn-primary" @click="updateSafetyStatus(r, 'processing')">处理中</button>
              <button class="btn btn-sm btn-secondary" @click="updateSafetyStatus(r, 'rejected')">驳回</button>
            </div>
            <div class="actions" v-else-if="r.status === 'processing'">
              <button class="btn btn-sm btn-primary" @click="updateSafetyStatus(r, 'processing')">跟进进度</button>
              <button class="btn btn-sm btn-success" @click="updateSafetyStatus(r, 'resolved')">完结</button>
              <button class="btn btn-sm btn-secondary" @click="updateSafetyStatus(r, 'rejected')">驳回</button>
            </div>
            <div class="actions" v-else>
              <span class="text-muted" style="font-size:12px">已完结，不可操作</span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 全局统计 ============ -->
    <div v-if="!props.wallMode && activePanel === 'gStats' && gStats">
      <div class="stats-grid">
        <div class="stat-card glass stat-blue">
          <div class="stat-head"><span class="stat-icon"><Icon name="users" :size="20" /></span></div>
          <div class="stat-value">{{ gStats.users.total }}</div>
          <div class="stat-label">总用户</div>
          <div class="stat-chips">
            <span class="chip chip-green">正常状态 {{ gStats.users.active }}</span>
            <span class="chip chip-red">封禁 {{ gStats.users.banned }}</span>
          </div>
        </div>
        <div class="stat-card glass stat-purple">
          <div class="stat-head"><span class="stat-icon"><Icon name="school" :size="20" /></span></div>
          <div class="stat-value">{{ gStats.walls.total }}</div>
          <div class="stat-label">校园墙</div>
          <div class="stat-chips">
            <span class="chip chip-warn">待审批 {{ gStats.walls.pendingApps }}</span>
          </div>
        </div>
        <div class="stat-card glass stat-green">
          <div class="stat-head"><span class="stat-icon"><Icon name="file" :size="20" /></span></div>
          <div class="stat-value">{{ gStats.posts.total }}</div>
          <div class="stat-label">总帖子</div>
          <div class="stat-chips"><span class="chip chip-green">今日 +{{ gStats.posts.today }}</span></div>
        </div>
        <div class="stat-card glass stat-cyan">
          <div class="stat-head"><span class="stat-icon"><Icon name="message" :size="20" /></span></div>
          <div class="stat-value">{{ gStats.comments }}</div>
          <div class="stat-label">总评论</div>
          <div class="stat-chips"><span class="chip chip-cyan">社区互动中</span></div>
        </div>
        <div class="stat-card glass stat-orange">
          <div class="stat-head"><span class="stat-icon">🆕</span></div>
          <div class="stat-value">{{ gStats.todayNewUsers }}</div>
          <div class="stat-label">今日新用户</div>
          <div class="stat-chips"><span class="chip chip-orange">今日注册</span></div>
        </div>
      </div>
    </div>

    <!-- ============ 全局用户 ============ -->
    <div v-if="!props.wallMode && activePanel === 'users'">
      <div class="filter-row">
        <input v-model="userFilter.q" placeholder="搜索用户名/昵称/真名" @keyup.enter="loadUsers" />
        <WallSelect v-model="userFilter.role" aria-label="筛选用户角色" :options="[{ value: '', label: '全部角色' }, { value: 'user', label: '普通用户' }, { value: 'admin', label: '全局管理员' }, { value: 'super_admin', label: '超级管理员' }]" />
        <WallSelect v-model="userFilter.status" aria-label="筛选用户状态" :options="[{ value: '', label: '全部状态' }, { value: 'active', label: '正常' }, { value: 'banned', label: '封禁' }]" />
        <button class="btn btn-sm btn-primary" @click="loadUsers">搜索</button>
      </div>
      <div class="user-list">
        <div v-for="u in users" :key="u.id" class="user-card glass">
          <div class="user-info">
            <strong>{{ u.nickname || u.username }}</strong>
            <span class="text-muted">@{{ u.username }}</span>
            <span class="role-tag" :class="u.role">{{ globalRoleLabel(u.role) }}</span>
            <span v-if="u.status === 'banned'" class="banned-tag">封禁({{ {login:'禁登录',post:'禁发帖',chat:'禁聊天',all:'全禁'}[u.ban_level] || '禁登录' }})</span>
          </div>
          <div class="actions" v-if="u.role !== 'super_admin' || can('global.user.role')">
            <button v-if="can('global.user.role') || can('global.user.ban')" class="btn btn-sm btn-primary" @click="openSettings(u)">角色 / 封禁</button>
            <button v-if="can('global.permission.manage')" class="btn btn-sm btn-secondary" @click="openPerms(u)">权限</button>
            <button v-if="u.status === 'banned'" class="btn btn-sm btn-success" @click="unbanUser(u.id)">解封</button>
            <button v-if="can('global.user.delete') && u.role !== 'super_admin'" class="btn btn-sm btn-danger" @click="deleteUser(u.id)">删除</button>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 建墙申请 ============ -->
    <div v-if="!props.wallMode && activePanel === 'wallApps'">
      <div v-if="wallApps.length === 0" class="empty-state"><div class="icon"><Icon name="school" :size="34" /></div><p>没有待审批的建墙申请</p><p class="text-muted" style="font-size:13px">用户提交申请后会显示在这里</p></div>
      <div class="report-list">
        <div v-for="a in wallApps" :key="a.id" class="report-card glass">
          <div class="report-header-row">
            <strong>{{ a.wall_name }}</strong>
            <span class="text-muted">申请人: {{ a.applicant_name }} (@{{ a.applicant_username }})</span>
          </div>
          <div class="report-body">{{ a.description || '(无简介)' }}</div>
          <div class="report-footer-row">
            <span></span>
            <div class="actions">
              <button class="btn btn-sm btn-success" @click="reviewWallApp(a.id, 'approve')">通过并建墙</button>
              <button class="btn btn-sm btn-danger" @click="reviewWallApp(a.id, 'reject')">拒绝</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 所有校园墙 ============ -->
    <div v-if="!props.wallMode && activePanel === 'allWalls' && can('global.wall.manage')" ref="allWallsPanel" tabindex="-1" aria-label="全部校园墙管理">
      <p v-if="!wallStore.currentWallId" class="text-muted">当前没有可用校园墙，仍可在此管理全部墙。</p>
      <div v-if="wallDeletionResultWarnings.length" class="wall-delete-warning" role="status">
        <strong>墙数据已永久删除，附件处理有以下提示：</strong>
        <ul><li v-for="(warning, index) in wallDeletionResultWarnings" :key="index">{{ warning }}</li></ul>
      </div>
      <p v-if="!allWalls.length" class="text-muted" role="status">暂无校园墙</p>
      <div class="user-list">
        <div v-for="w in allWalls" :key="w.id" class="user-card glass">
          <div class="user-info">
            <strong>{{ w.name }}</strong>
            <span class="text-muted">墙主: {{ w.owner_name || '(无)' }} · {{ w.member_count }}人 · {{ w.post_count }}帖</span>
            <span v-if="w.status !== 'active'" class="banned-tag">已停用</span>
          </div>
          <div class="actions">
            <button class="btn btn-sm" :class="w.status === 'active' ? 'btn-danger' : 'btn-success'" :disabled="wallDeletionBusy" @click="toggleWallStatus(w)">
              {{ w.status === 'active' ? '停用' : '启用' }}
            </button>
            <button class="btn btn-sm btn-danger wall-delete-trigger" :aria-label="'永久删除校园墙「' + w.name + '」'" :disabled="wallDeletionBusy" @click="openWallDeletion(w)">永久删除</button>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 用户举报（全局） ============ -->
    <div v-if="!props.wallMode && activePanel === 'userReports'">
      <div class="filter-row">
        <WallSelect v-model="userReportStatusFilter" aria-label="用户举报状态" :options="[{ value: '', label: '全部' }, { value: 'pending', label: '待处理' }, { value: 'resolved', label: '已处理' }]" @change="loadUserReports" />
      </div>
      <div v-if="userReports.length === 0" class="empty-state"><div class="icon"><Icon name="flag" :size="34" /></div><p>没有用户举报</p><p class="text-muted" style="font-size:13px">被举报的用户会连同累计次数显示在这里</p></div>
      <div class="report-list">
        <div v-for="r in userReports" :key="r.id" class="report-card glass">
          <div class="report-header-row">
            <span>被举报: {{ r.reported_name }} (@{{ r.reported_username }})<span class="ur-count-badge">累计{{ r.total_reports_count }}次</span></span>
            <span class="report-status-badge" :class="r.status">{{ r.status === 'pending' ? '待处理' : '已处理' }}</span>
          </div>
          <div class="report-body">举报人: {{ r.reporter_name }}<br>原因: {{ r.reason }}<span v-if="r.wall_name"> · 来自「{{ r.wall_name }}」</span></div>
          <div v-if="r.evidence_messages" class="evidence-box"><pre class="evidence-pre">{{ r.evidence_messages }}</pre></div>
          <div class="report-footer-row" v-if="r.status === 'pending'">
            <span></span>
            <div class="actions">
              <button class="btn btn-sm btn-danger" @click="reviewUserReport(r.id, 'ban')">封号</button>
              <button class="btn btn-sm btn-danger" @click="reviewUserReport(r.id, 'permanent_ban')">永久封号</button>
              <button class="btn btn-sm btn-primary" @click="reviewUserReport(r.id, 'warn')">警告</button>
              <button class="btn btn-sm btn-secondary" @click="reviewUserReport(r.id, 'reject')">驳回</button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ============ 封禁日志 ============ -->
    <div v-if="activePanel === 'banLogs' && canOpenPanel('banLogs')">
      <div class="section">
        <h2>封禁日志</h2>
        <p class="text-muted" style="font-size:13px;margin-bottom:12px">
          {{ props.wallMode ? '仅显示当前校园墙的封禁与解封记录，最多显示最近 200 条。' : '全局与墙内的每一次封禁 / 解封都会记录在此，最多显示最近 200 条。' }}
        </p>

        <LoadingState v-if="banLogsLoading" label="正在加载封禁日志…" />

        <div v-else-if="banLogs.length === 0" class="empty-state">
          <div class="icon"><Icon name="file" :size="34" /></div>
          <p>还没有任何封禁记录</p>
          <p class="text-muted" style="font-size:13px">这是好事 —— 说明社区暂时没有需要处置的情况</p>
        </div>

        <div v-else class="ban-log-list">
          <div v-for="log in banLogs" :key="log.id" class="ban-log-card glass">
            <div class="ban-log-head">
              <span class="ban-log-action" :class="log.action">
                {{ log.action === 'ban' ? '封禁' : '解封' }}
              </span>
              <span class="ban-log-scope">
                {{ log.scope === 'wall' ? `墙内 · ${log.wall_name || (props.wallMode ? currentWall?.name : '') || '已删除的墙'}` : '全站' }}
              </span>
              <span class="text-muted ban-log-time">{{ new Date(log.created_at).toLocaleString('zh-CN') }}</span>
            </div>
            <div class="ban-log-body">
              <span>对象：<strong>{{ log.target_nickname || log.target_username || `#${log.target_user_id}` }}</strong></span>
              <span>操作人：{{ log.operator_nickname || log.operator_username || '系统' }}</span>
              <span v-if="log.action === 'ban'">
                时长：{{ log.duration_minutes > 0 ? `${log.duration_minutes} 分钟` : '永久' }}
              </span>
            </div>
            <div v-if="log.reason" class="ban-log-reason">原因：{{ log.reason }}</div>
          </div>
        </div>
      </div>
    </div>

    <!-- Bug 反馈面板 -->
    <div v-if="!props.wallMode && activePanel === 'bugReports'" class="section">
      <h2>Bug 反馈</h2>
      <p class="text-muted" style="font-size:13px;margin-bottom:12px">用户提交的 Bug 反馈，可查看并回复。</p>

      <LoadingState v-if="bugReportsLoading" label="正在加载反馈…" />
      <div v-else-if="bugReports.length === 0" class="empty-state">
        <div class="icon"><Icon name="check-circle" :size="34" /></div>
        <p>暂无 Bug 反馈</p>
      </div>
      <div v-else class="bug-report-list">
        <div v-for="r in bugReports" :key="r.id" class="bug-report-card glass">
          <div class="bug-report-head">
            <span class="report-status-badge" :class="r.status">{{ reportStatusLabel(r.status) }}</span>
            <span class="bug-report-reporter text-muted">{{ r.reporter_name || r.reporter_username }}</span>
            <span class="text-muted bug-report-time">{{ new Date(r.created_at).toLocaleString('zh-CN') }}</span>
          </div>
          <div class="bug-report-title"><strong>{{ r.title }}</strong></div>
          <div class="bug-report-content">{{ r.content }}</div>
          <div v-if="reportImages(r.images).length" class="bug-report-images">
            <a v-for="(image, i) in reportImages(r.images)" :key="image" :href="image" target="_blank" rel="noopener noreferrer" :aria-label="'在新标签页查看问题截图 ' + (i + 1)">
              <img :src="image" :alt="'问题截图 ' + (i + 1)" class="bug-thumb" loading="lazy" referrerpolicy="no-referrer" />
            </a>
          </div>
          <div v-if="r.reply" class="bug-report-reply">
            <span class="text-muted">管理员回复：</span>{{ r.reply }}
          </div>
          <div class="bug-report-actions">
            <WallSelect class="pref-select" aria-label="反馈处理状态" :disabled="bugBusy.has(r.id)" v-model="r._status" :options="[{ value: 'pending', label: '待处理' }, { value: 'processing', label: '处理中' }, { value: 'resolved', label: '已处理' }, { value: 'rejected', label: '已驳回' }]" @change="updateBugReportStatus(r.id, r._status)" />
            <input v-model="r._reply" aria-label="回复反馈" type="text" placeholder="回复内容（可选）" class="reply-input" />
            <button class="btn btn-primary btn-sm" :disabled="bugBusy.has(r.id)" @click="updateBugReportStatus(r.id, r._status || r.status, r._reply)">回复</button>
          </div>
        </div>
      </div>
    </div>

    <!-- 数据库管理面板（仅 global.db.manage） -->
    <div v-if="!props.wallMode && activePanel === 'dbops'" class="section">
      <h2>数据库管理</h2>
      <p class="text-muted" style="font-size:13px;margin-bottom:14px">备份 / 访问白名单 / 一键删库。仅超级管理员可操作。</p>

      <!-- 状态 -->
      <div v-if="dbStatus" class="stats-grid">
        <div class="stat-card glass stat-blue">
          <div class="stat-value">{{ fmtSize(dbStatus.db_size) }}</div>
          <div class="stat-label">数据库大小</div>
        </div>
        <div class="stat-card glass stat-purple">
          <div class="stat-value">{{ dbStatus.total_rows }}</div>
          <div class="stat-label">总行数 · {{ dbStatus.tables.length }} 张表</div>
        </div>
        <div class="stat-card glass stat-green">
          <div class="stat-value">{{ dbStatus.backups }}</div>
          <div class="stat-label">备份份数</div>
        </div>
        <div class="stat-card glass stat-blue">
          <div class="stat-value">{{ fmtSize(dbStatus.upload_size || 0) }}</div>
          <div class="stat-label">上传文件体积</div>
        </div>
      </div>

      <!-- 备份 -->
      <div class="db-sub-title">备份管理</div>
      <div class="db-toolbar">
        <button class="btn btn-primary btn-sm" @click="makeBackup">立即备份</button>
        <button class="btn btn-secondary btn-sm" @click="loadBackups">刷新列表</button>
      </div>
      <LoadingState v-if="dbBackupsLoading" label="正在加载备份列表…" />
      <div v-else-if="dbBackups.length === 0" class="empty-state" style="padding:20px">
        <p>还没有备份，点击「立即备份」创建第一份</p>
      </div>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th>备份文件</th><th>大小</th><th>时间</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="b in dbBackups" :key="b.name">
              <td class="mono">{{ b.name }}</td>
              <td>{{ fmtSize(b.size) }}</td>
              <td>{{ new Date(b.created_at).toLocaleString('zh-CN') }}</td>
              <td>
                <button class="btn btn-secondary btn-sm" @click="downloadBackup(b.name)">下载</button>
                <button class="btn btn-danger btn-sm" @click="askDeleteBackup(b.name)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <!-- IP 白名单 -->
      <div class="db-sub-title">访问 IP 白名单</div>
      <p class="text-muted" style="font-size:12px;margin-bottom:10px">
        控制谁能访问管理后台（或整个 API）。环境变量 <code>ADMIN_IP_WHITELIST</code> 的条目始终生效 ——
        即使数据库被清空也能进入管理面。
        <template v-if="wlMyIp">　你的 IP：<code>{{ wlMyIp }}</code></template>
      </p>
      <div class="wl-mode-row">
        <label class="text-muted" style="font-size:13px">保护范围</label>
        <WallSelect v-model="wlMode" class="pref-select" aria-label="IP 白名单保护范围" :options="[{ value: 'off', label: '关闭（不限制）' }, { value: 'admin', label: '仅管理后台 / Dashboard' }, { value: 'all', label: '整个 API（内网部署模式）' }]" />
      </div>
      <div class="wl-tags">
        <span v-for="(e, i) in wlEntries" :key="e" class="wl-tag mono">
          {{ e }}
          <button class="wl-tag-x" :aria-label="'移除 ' + e" @click="removeWlEntry(i)">×</button>
        </span>
        <span v-if="wlEntries.length === 0" class="text-muted" style="font-size:12px">（未配置条目）</span>
      </div>
      <div v-if="wlEnvEntries.length" class="text-muted" style="font-size:12px;margin-bottom:10px">
        环境变量条目：{{ wlEnvEntries.join(', ') }}
      </div>
      <div class="wl-add-row">
        <input v-model="wlNewEntry" class="wl-input mono" placeholder="如 10.8.0.5、192.168.*、::1"
               @keydown.enter="addWlEntry" />
        <button class="btn btn-secondary btn-sm" @click="addWlEntry">添加</button>
        <button class="btn btn-primary btn-sm" @click="saveWhitelist">保存白名单</button>
      </div>

      <!-- 删库危险区 -->
      <div class="danger-zone">
        <div class="db-sub-title danger">危险区 · 一键删库</div>
        <p class="text-muted" style="font-size:12px;margin-bottom:12px">
          清空全部数据（保留表结构），settings 一并清除，之后前端会重新出现初始化向导。
          执行前会自动生成 pre-wipe 备份；服务端强制 10 秒冷却，防止误触。
        </p>
        <template v-if="wipeStep === 0">
          <button class="btn btn-danger" @click="wipePrepare" :disabled="wipeBusy">生成 6 位删库验证码</button>
        </template>
        <template v-else>
          <div class="wipe-code mono">{{ wipeCode }}</div>
          <div class="wipe-exec-row">
            <input v-model="wipeInput" class="wipe-input mono" maxlength="6"
                   placeholder="输入上方 6 位验证码" />
            <button class="btn btn-danger" :disabled="wipeCountdown > 0 || wipeBusy || !wipeInput.trim()" @click="wipeExecute">
              {{ wipeCountdown > 0 ? `请等待 ${wipeCountdown} 秒…` : '确认删库' }}
            </button>
            <button class="btn btn-secondary" @click="wipeStep = 0; clearInterval(wipeTimer)">取消</button>
          </div>
        </template>
      </div>
    </div>

    </div>
    </div>
    <!-- /admin-layout -->
    <!-- 永久删除校园墙：先读取影响预览，再收集精确确认与当前密码。 -->
    <div v-if="!props.wallMode && showWallDeletion" class="modal-overlay wall-delete-overlay" @click.self="closeWallDeletion">
      <form ref="wallDeletionModal" tabindex="-1" class="modal glass-strong wall-delete-modal" role="dialog" aria-modal="true" aria-labelledby="wall-delete-title" aria-describedby="wall-delete-warning" :aria-busy="wallDeletionLoading || wallDeletionBusy" @submit.prevent="doDeleteWall">
        <div class="modal-header">
          <h3 id="wall-delete-title">永久删除校园墙</h3>
          <button type="button" class="close-btn" aria-label="取消永久删除" data-focus-initial :disabled="wallDeletionBusy" @click="closeWallDeletion"><Icon name="close" :size="17" /></button>
        </div>
        <div class="wall-delete-content">
          <div id="wall-delete-warning" class="wall-delete-warning">
            <strong>危险操作：永久删除，无法撤销或恢复。</strong>
            <p>将删除「{{ wallDeletionPreview?.wall.name || wallDeletionTarget?.name }}」及其关联内容。成员账号会保留，删墙不等于删除用户；其他墙及全局数据不受影响。</p>
          </div>
          <LoadingState v-if="wallDeletionLoading" label="正在计算删除影响…" :size="28" />
          <div v-if="wallDeletionError" class="wall-delete-error" role="alert">{{ wallDeletionError }}</div>
          <template v-if="wallDeletionPreview">
            <h4>删除影响预览</h4>
            <dl class="wall-delete-counts">
              <div v-for="item in WALL_DELETION_COUNTS" :key="item.key">
                <dt>{{ item.label }}</dt><dd>{{ wallDeletionPreview.counts[item.key].toLocaleString() }}</dd>
              </div>
            </dl>
            <p class="text-muted wall-delete-note">计数为当前预览，最终删除时会重新统计，期间新增的本墙内容也会被删除。本次保留附件文件，需在独立存储清理流程中核对。</p>
            <ul v-if="wallDeletionPreview.warnings.length" class="wall-delete-note"><li v-for="(warning, index) in wallDeletionPreview.warnings" :key="index">{{ warning }}</li></ul>
            <fieldset class="wall-delete-fields" :disabled="wallDeletionBusy">
              <div class="form-group">
                <label for="wall-delete-name">输入完整墙名以确认</label>
                <p id="wall-delete-name-hint" class="wall-delete-name">{{ wallDeletionPreview.wall.name }}</p>
                <input id="wall-delete-name" v-model="wallDeletionName" type="text" autocomplete="off" autocapitalize="off" :spellcheck="false" aria-describedby="wall-delete-name-hint" required />
                <p v-if="wallDeletionName && wallDeletionName !== wallDeletionPreview.wall.name" class="wall-delete-error">墙名必须完全一致，包括空格与大小写。</p>
              </div>
              <div class="form-group">
                <label for="wall-delete-password">你的当前登录密码</label>
                <input id="wall-delete-password" v-model="wallDeletionPassword" type="password" autocomplete="current-password" required />
              </div>
              <label class="wall-delete-ack"><input v-model="wallDeletionAcknowledged" type="checkbox" required /><span>我已核对影响，理解本墙内容将被永久删除且无法恢复。</span></label>
            </fieldset>
          </template>
          <button v-if="!wallDeletionLoading" type="button" class="btn btn-secondary" :disabled="wallDeletionBusy" @click="loadWallDeletionPreview">{{ wallDeletionPreview ? '刷新影响预览' : '重试加载预览' }}</button>
        </div>
        <div class="modal-actions wall-delete-actions">
          <button type="button" class="btn btn-secondary" :disabled="wallDeletionBusy" @click="closeWallDeletion">取消</button>
          <button type="submit" class="btn btn-danger" :disabled="!canDeleteWall"><LoadingIndicator v-if="wallDeletionBusy" :size="18" decorative />{{ wallDeletionBusy ? '正在永久删除…' : '永久删除此墙' }}</button>
        </div>
      </form>
    </div>
    <!-- 用户设置弹窗 -->
    <!-- 权限编辑：名号带出默认权限，在其上逐条加减 -->
    <div v-if="!props.wallMode && showPerms" class="modal-overlay" @click.self="showPerms = false">
      <div ref="permissionsModal" tabindex="-1" class="modal glass-strong perm-modal" role="dialog" aria-modal="true" aria-label="编辑用户权限">
        <div class="modal-header">
          <h3>权限 · {{ permUser?.nickname || permUser?.username }}</h3>
          <button class="close-btn" aria-label="关闭" @click="showPerms = false"><Icon name="close" :size="17" /></button>
        </div>
        <div class="modal-body">
          <div class="perm-scope-row">
            <label>
              作用域：
              <WallSelect v-model="permScope" :options="[{ value: 0, label: '全局（墙级权限在此授予时对所有墙生效）' }, ...wallStore.myWalls.map(wall => ({ value: Number(wall.id), label: '仅「' + wall.name + '」' }))]" @change="loadPermData" />
            </label>
            <span class="text-muted perm-role-hint">
              名号：{{ globalRoleLabel(permUser?.role) }}
              <template v-if="permScope > 0 && permData?.wall_role"> · 墙内 {{ wallRoleLabel(permData.wall_role) }}</template>
              　·　「继承」跟着名号走，括号里是它当前的实际效果
            </span>
          </div>

          <div class="perm-toolbar">
            <input v-model="permFilter" class="perm-search" type="search" placeholder="搜索权限名或 key…" />
            <label class="perm-toggle">
              <input type="checkbox" v-model="permOnlyChanged" /> 只看已修改
            </label>
            <span class="perm-summary" :class="{ dirty: changedCount > 0 }">
              {{ changedCount > 0 ? `已改 ${changedCount} 项` : '全部继承' }}
            </span>
            <button v-if="changedCount > 0" class="perm-reset" @click="resetAllPerms">全部改回继承</button>
          </div>

          <LoadingState v-if="permLoading" label="正在加载权限…" :size="28" />
          <template v-else-if="permData">
            <p v-if="!permGroups.length" class="text-muted perm-empty">没有匹配的权限</p>
            <div v-for="g in permGroups" :key="g.name" class="perm-group">
              <button class="perm-group-head" :aria-expanded="isGroupOpen(g.name)" @click="toggleGroup(g.name)">
                <Icon class="perm-caret" :class="{ open: isGroupOpen(g.name) }" name="chevron-right" :size="14" />
                <span class="perm-group-name">{{ g.name }}</span>
                <span class="perm-group-count">{{ g.items.length }}</span>
                <span v-if="g.changed" class="perm-group-changed">{{ g.changed }} 项已改</span>
              </button>
              <div v-show="isGroupOpen(g.name)" class="perm-group-body">
                <div v-for="item in g.items" :key="item.key" class="perm-row">
                  <div class="perm-name">
                    <span class="perm-label">{{ item.label }}</span>
                    <code class="perm-key">{{ item.key }}</code>
                  </div>
                  <div class="seg" role="group" :aria-label="item.label">
                    <button type="button" class="seg-btn" :class="{ active: choiceOf(item.key) === 'inherit' }"
                            @click="setPermChoice(item.key, 'inherit')">
                      继承<small>{{ isInherited(item.key) ? '有' : '无' }}</small>
                    </button>
                    <button type="button" class="seg-btn seg-grant" :class="{ active: choiceOf(item.key) === 'grant' }"
                            @click="setPermChoice(item.key, 'grant')">授予</button>
                    <button type="button" class="seg-btn seg-deny" :class="{ active: choiceOf(item.key) === 'deny' }"
                            @click="setPermChoice(item.key, 'deny')">拒绝</button>
                  </div>
                </div>
              </div>
            </div>
          </template>
        </div>
        <div class="modal-actions">
          <button class="btn btn-secondary" @click="showPerms = false">取消</button>
          <button class="btn btn-primary" :disabled="permSaving || permLoading" @click="savePerms">
            <LoadingIndicator v-if="permSaving" :size="18" decorative />{{ permSaving ? '保存中…' : '保存' }}
          </button>
        </div>
      </div>
    </div>

    <div v-if="!props.wallMode && showSettings" class="modal-overlay" @click.self="showSettings = false">
      <div ref="settingsModal" tabindex="-1" class="modal glass-strong" role="dialog" aria-modal="true" aria-label="用户设置">
        <h3>用户设置 · {{ settingsUser?.username }}</h3>
        <div class="form-group">
          <label>全局角色</label>
          <WallSelect v-model="settingsForm.role" aria-label="全局角色" :options="[{ value: 'user', label: '普通用户' }, { value: 'admin', label: '全局管理员' }, { value: 'super_admin', label: '超级管理员' }]" />
        </div>
        <div class="form-group">
          <label for="ban-duration">封禁时长 (分钟, 0=永久, 最长 525600)</label>
          <input id="ban-duration" type="number" v-model="settingsForm.ban_duration" min="0" max="525600" />
        </div>
        <div class="form-group">
          <label for="ban-level">封禁级别</label>
          <WallSelect id="ban-level" v-model="settingsForm.ban_level" :options="[{ value: 'login', label: '禁止登录' }, { value: 'post', label: '禁止发帖' }, { value: 'chat', label: '禁止聊天' }, { value: 'all', label: '全部禁止' }]" />
        </div>
        <div class="form-group">
          <label for="ban-reason">封禁原因 <span class="req">*</span></label>
          <input id="ban-reason" type="text" v-model="settingsForm.ban_reason"
                 maxlength="200" placeholder="会通过站内信告知对方，并记入封禁日志" />
        </div>
        <div class="modal-actions">
          <button class="btn btn-success" @click="saveSettings">保存角色</button>
          <button class="btn btn-danger" @click="banFromModal">封禁</button>
          <button class="btn btn-secondary" @click="showSettings = false">取消</button>
        </div>
      </div>
    </div>

    <!-- ===== 确认弹窗 ===== -->

    <!-- 移除成员 -->
    <ConfirmModal
      :show="showRemoveConfirm" title="移除成员"
      message="确定移除该成员？"
      confirm-text="移除" cancel-text="取消" :danger="true"
      @confirm="doRemoveMember"
      @update:show="showRemoveConfirm = $event"
    />

    <!-- 删除备份 -->
    <ConfirmModal
      :show="showDeleteBackupConfirm" title="删除备份"
      :message="`确定删除备份「${backupTarget}」？删除后不可恢复。`"
      confirm-text="删除" cancel-text="取消" :danger="true"
      @confirm="doDeleteBackup"
      @update:show="showDeleteBackupConfirm = $event"
    />

    <!-- 转让墙主 -->
    <ConfirmModal
      :show="showTransferConfirm" title="转让墙主"
      message="确定将墙主转让给该成员？此操作需超级管理员或当前墙主权限。"
      confirm-text="确定转让" cancel-text="取消" :danger="false"
      @confirm="doTransferOwner"
      @update:show="showTransferConfirm = $event"
    />

    <!-- 删除公告 -->
    <ConfirmModal
      :show="showDeleteAnnConfirm" title="删除公告"
      message="确定删除?"
      confirm-text="删除" cancel-text="取消" :danger="true"
      @confirm="doDeleteAnnouncement"
      @update:show="showDeleteAnnConfirm = $event"
    />

    <!-- 删除分类 -->
    <ConfirmModal
      :show="showDeleteCategoryConfirm" title="删除分类"
      :message="`确定删除分类「${confirmTarget}」？该分类下的帖子将移至「其他」`"
      confirm-text="删除" cancel-text="取消" :danger="true"
      @confirm="doDeleteCategory"
      @update:show="showDeleteCategoryConfirm = $event"
    />

    <!-- 删除账号 -->
    <ConfirmModal
      :show="showDeleteUserConfirm" title="删除账号"
      message="确定删除该账号? 此操作不可恢复!"
      confirm-text="删除" cancel-text="取消" :danger="true"
      @confirm="doDeleteUser"
      @update:show="showDeleteUserConfirm = $event"
    />

    <!-- 墙内封禁 -->
    <ConfirmModal
      :show="showBanWallConfirm"
      title="禁入本墙"
      :message="confirmTarget ? `禁止「${confirmTarget.nickname || confirmTarget.username}」进入本墙` : ''"
      confirm-text="封禁" cancel-text="取消" :danger="true"
      :prompt="false"
      @confirm="doBanMember"
      @update:show="showBanWallConfirm = $event"
    >
      <div class="form-group">
        <label for="wall-ban-duration">封禁时长（分钟，0 表示永久）</label>
        <input id="wall-ban-duration" type="number" v-model="banDuration" min="0" max="525600" step="1" />
      </div>
      <div class="form-group">
        <label for="wall-ban-reason">封禁原因</label>
        <textarea id="wall-ban-reason" v-model="banReason" rows="3" maxlength="1000" placeholder="会通过站内信告知对方" required></textarea>
      </div>
    </ConfirmModal>

    <!-- 解除封禁 -->
    <ConfirmModal
      :show="showUnbanConfirm" title="解除封禁"
      message="确定解除该成员的封禁？"
      confirm-text="解封" cancel-text="取消" :danger="false"
      @confirm="doUnbanMember"
      @update:show="showUnbanConfirm = $event"
    />

    <!-- 安全举报处理备注 -->
    <ConfirmModal
      :show="showSafetyNote" title="处理备注"
      message="输入处理备注（可选）"
      confirm-text="确定" cancel-text="取消" :danger="false"
      :prompt="true" v-model:prompt-value="safetyNote" prompt-placeholder="备注..."
      @confirm="doUpdateSafetyStatus"
      @update:show="showSafetyNote = $event"
    />

    <!-- 用户举报警告 -->
    <ConfirmModal
      :show="showWarnConfirm" title="警告用户"
      message="请输入警告内容（将发送给被举报用户）："
      confirm-text="发送警告" cancel-text="取消" :danger="false"
      :prompt="true" v-model:prompt-value="warnText" prompt-placeholder="警告内容..."
      @confirm="doReviewUserReport"
      @update:show="showWarnConfirm = $event"
    />

    <!-- 用户举报封号 -->
    <ConfirmModal
      :show="showBanReportConfirm" title="封号"
      message="封号时长（分钟，如 1440 = 1天）："
      confirm-text="封号" cancel-text="取消" :danger="true"
      :prompt="true" v-model:prompt-value="banReportDuration" prompt-placeholder="1440"
      @confirm="doReviewUserReport"
      @update:show="showBanReportConfirm = $event"
    />

    <!-- 用户举报处理反馈 -->
    <ConfirmModal
      :show="showReportFeedback" title="处理反馈"
      message="反馈给举报人的处理结果说明（可选）："
      confirm-text="确定" cancel-text="取消" :danger="false"
      :prompt="true" v-model:prompt-value="reportFeedback" prompt-placeholder="反馈说明..."
      @confirm="doReviewUserReport"
      @update:show="showReportFeedback = $event"
    />
  </div>
</template>

<style scoped>
.admin-page { animation: fadeIn 0.5s ease; }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
h2 { font-size: 1.5rem; margin-bottom: 16px; }

.error-banner { display: flex; align-items: center; gap: 8px; background: rgba(255,107,107,0.2); border: 1px solid rgba(255,107,107,0.3); color: var(--danger-light); padding: 12px 16px; border-radius: var(--radius-md); margin-bottom: 16px; }

.wall-admin-context { margin: -8px 0 20px; line-height: 1.7; overflow-wrap: anywhere; }
.wall-admin-migration { padding: 16px; border-radius: var(--radius-md); line-height: 1.8; margin-bottom: 16px; }
.wall-admin-migration a { margin-left: 8px; }

/* ===== 左侧栏 + 内容面板布局 ===== */
.admin-layout {
  display: flex;
  gap: 16px;
  align-items: flex-start;
}

.admin-sidebar {
  width: 224px;
  flex-shrink: 0;
  position: sticky;
  top: 76px;
  padding: 12px;
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}

.side-group { display: flex; flex-direction: column; gap: 2px; }

.side-group-title {
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--text-muted);
  text-transform: uppercase;
  letter-spacing: 0.5px;
  padding: 4px 10px 6px;
}

.side-item {
  position: relative;
  min-height: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  color: var(--text-secondary);
  padding: 9px 12px;
  font-size: 0.875rem;
  font-weight: 500;
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: all 0.2s;
}

.side-item:hover {
  background: var(--bg-card-hover);
  color: var(--text-primary);
}

.side-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  width: 3px;
  height: 18px;
  border-radius: var(--radius-pill);
  background: var(--accent-1);
  transform: translateY(-50%);
  opacity: 0;
  pointer-events: none;
}

.side-item.active {
  background: transparent;
  color: var(--text-link);
  font-weight: 600;
}
.side-item.active::before { opacity: 1; }

.admin-panel { flex: 1; min-width: 0; animation: fadeIn 0.3s ease; }

.badge { background: var(--danger); color: #fff; font-size: 0.6875rem; padding: 2px 6px; border-radius: var(--radius-md); }

@media (max-width: 768px) {
  /* 纵向布局仍需拉伸面板，避免内容固有宽度把移动视口撑开。 */
  .admin-layout { flex-direction: column; align-items: stretch; }
  .admin-sidebar {
    position: static;
    width: 100%;
    max-height: none;
    flex-direction: row;
    overflow-x: auto;
    gap: 8px;
    padding: 8px;
  }
  .side-group { flex-direction: row; flex-wrap: nowrap; }
  .side-group-title { display: none; }
  .side-item { white-space: nowrap; }
}

.section { margin-bottom: 20px; }
.section h2 { font-size: 1.125rem; margin-bottom: 12px; }

.pending-card { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: rgba(255,200,0,0.08); border: 1px solid rgba(255,200,0,0.2); border-radius: var(--radius-md); margin-bottom: 8px; }

.stats-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }

.stat-card {
  padding: 18px 20px;
  border-radius: var(--radius-md);
  position: relative;
  overflow: hidden;
}

.stat-card::before {
  content: '';
  position: absolute;
  top: -30px;
  right: -30px;
  width: 90px;
  height: 90px;
  border-radius: 50%;
  opacity: 0.12;
  pointer-events: none;
}

.stat-blue::before { background: #667eea; }
.stat-purple::before { background: #764ba2; }
.stat-green::before { background: #2ed573; }
.stat-red::before { background: var(--danger); }
.stat-cyan::before { background: #17c3b2; }
.stat-orange::before { background: #ffa502; }

.stat-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.stat-icon {
  color: var(--text-secondary);
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--radius-md);
  background: var(--bg-input);
}
.stat-value { font-size: 1.875rem; font-weight: 800; line-height: 1.1; color: var(--text-primary); }
.stat-label { font-size: 0.8125rem; color: var(--text-muted); margin-top: 4px; }

.stat-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.chip {
  font-size: 0.6875rem;
  padding: 3px 10px;
  border-radius: var(--radius-xl);
  font-weight: 600;
}
.chip-blue { background: color-mix(in srgb, var(--accent-1) 18%, transparent); color: var(--text-link); }
.chip-purple { background: rgba(168,85,247,0.18); color: #d8b4fe; }
.chip-green { background: rgba(46,213,115,0.18); color: var(--success); }
.chip-red { background: rgba(255,107,107,0.18); color: var(--danger-light); }
.chip-cyan { background: rgba(23,195,178,0.18); color: #9ef0e6; }
.chip-orange { background: rgba(255,165,2,0.18); color: var(--warning); }
.chip-warn { background: rgba(255,200,0,0.18); color: var(--warning); }

.chip.pulse { animation: chipPulse 1.6s ease-in-out infinite; }
@keyframes chipPulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}

.user-list { display: flex; flex-direction: column; gap: 10px; }
.user-card { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-radius: var(--radius-md); flex-wrap: wrap; gap: 8px; }
.user-info { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.actions { display: flex; gap: 8px; align-items: center; }

.role-tag { font-size: 0.6875rem; padding: 2px 8px; border-radius: var(--radius-xs); }
.role-tag.super_admin, .role-tag.owner { background: rgba(255,215,0,0.2); color: #ffd700; }
.role-tag.admin { background: color-mix(in srgb, var(--accent-1) 20%, transparent); color: var(--text-link); }
.role-tag.tree_hole { background: rgba(46,213,115,0.2); color: var(--success); }
.role-tag.member, .role-tag.user { background: rgba(46,213,115,0.2); color: var(--success); }
.banned-tag { font-size: 0.6875rem; padding: 2px 8px; border-radius: var(--radius-xs); background: rgba(255,107,107,0.2); color: var(--danger-light); }

/* 封禁日志 */
.ban-log-list { display: flex; flex-direction: column; gap: var(--space-2); }
.ban-log-card { padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); }
.ban-log-head {
  display: flex; align-items: center; gap: var(--space-2);
  flex-wrap: wrap; margin-bottom: var(--space-2);
}
.ban-log-action { font-size: 0.8125rem; font-weight: 600; }
.ban-log-action.ban { color: var(--danger-light); }
.ban-log-action.unban { color: var(--success-light); }
.ban-log-scope {
  font-size: 0.6875rem; padding: 2px 8px; border-radius: var(--radius-pill);
  background: var(--bg-input); color: var(--text-secondary);
}
.ban-log-time { margin-left: auto; font-size: 0.75rem; }
.ban-log-body {
  display: flex; flex-wrap: wrap; gap: var(--space-4);
  font-size: 0.8125rem; color: var(--text-secondary);
}
.ban-log-reason {
  margin-top: var(--space-2); padding-top: var(--space-2);
  border-top: 1px solid var(--border);
  font-size: 0.8125rem; color: var(--text-muted); word-break: break-word;
}
.req { color: var(--danger); }

.filter-row { display: flex; gap: 8px; margin-bottom: 16px; flex-wrap: wrap; align-items: center; }
.filter-row input, .filter-row .wall-select { flex: 1; min-width: 100px; }

.wall-select { padding: 6px 10px; font-size: 0.8125rem; }

/* 成员管理按钮统一大小 */
/* 成员管理的一排操作控件。原来 select 完全没样式（浏览器默认外观，高度与字号
   都和 .btn-sm 对不上），按钮又只有 min-width:68px —— 「移除」两字撑不满、
   四字标签又超出，于是宽高都不齐。这里统一高度与最小宽度。 */
.actions .btn,
.actions .wall-select {
  min-height: 30px;
  box-sizing: border-box;
  font-size: 0.75rem;
  line-height: 1.4;
  border-radius: var(--radius-sm);
}
.actions .btn {
  min-width: 78px;                 /* 容得下「解除封禁」这类四字标签 */
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.actions .wall-select {
  min-width: 112px;
  padding: 0 10px;
}
.actions .wall-select:focus-visible { border-color: var(--text-link); }

@media (max-width: 640px) {
  .actions { flex-wrap: wrap; }
  .actions .btn, .actions .wall-select { flex: 1 1 auto; }
}

.ann-form { padding: 20px; border-radius: var(--radius-md); margin-bottom: 16px; }
.ann-form h3 { margin-bottom: 12px; }
.ann-form input, .ann-form textarea { margin-bottom: 10px; }
.ann-options { display: flex; gap: 16px; align-items: center; margin-bottom: 4px; flex-wrap: wrap; }
.ann-delete-at { display: flex; align-items: center; gap: 8px; font-size: 0.8125rem; color: var(--text-secondary); }
.ann-card { padding: 16px; border-radius: var(--radius-md); margin-bottom: 10px; }
.ann-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
.ann-body { font-size: 0.875rem; line-height: 1.6; margin-bottom: 8px; }

.empty { text-align: center; padding: 32px; color: var(--text-muted); }

.modal-overlay { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.6); display: flex; justify-content: center; align-items: center; z-index: 2000; }
.modal { padding: 24px; border-radius: var(--radius-lg); width: 90%; max-width: 400px; }
.modal h3 { margin-bottom: 16px; }
.modal .form-group { margin-bottom: 12px; }
.modal .form-group label { display: block; margin-bottom: 4px; font-size: 0.8125rem; color: var(--text-secondary); }
.modal .form-group input, .modal .form-group .wall-select { width: 100%; }
.modal-actions { display: flex; gap: 12px; justify-content: flex-end; margin-top: 18px; }

.report-list { display: flex; flex-direction: column; gap: 10px; }
.report-card { padding: 16px; border-radius: var(--radius-md); }
.report-header-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; flex-wrap: wrap; gap: 8px; }
.report-code { font-family: monospace; font-weight: 700; color: var(--text-link); letter-spacing: 1px; margin-right: 8px; }
.report-type-tag { font-size: 0.75rem; padding: 2px 8px; border-radius: var(--radius-xs); background: rgba(255,107,107,0.15); color: var(--danger-light); }
.report-status-badge { font-size: 0.75rem; padding: 3px 10px; border-radius: var(--radius-md); font-weight: 600; }
.report-status-badge.pending { background: rgba(255,200,0,0.2); color: var(--warning); }
.report-status-badge.processing { background: color-mix(in srgb, var(--accent-1) 20%, transparent); color: var(--text-link); }
.report-status-badge.resolved { background: rgba(46,213,115,0.2); color: var(--success); }
.report-status-badge.rejected { background: rgba(255,107,107,0.2); color: var(--danger-light); }
.report-body { font-size: 0.875rem; line-height: 1.5; color: var(--text-secondary); margin-bottom: 8px; white-space: pre-wrap; word-break: break-word; }
/* 帖子分类是中性信息，不能套用红底的 .report-type-tag（那个表示举报类型） */
.post-cat-tag { font-size: 0.75rem; padding: 2px 8px; margin: 0 4px; border-radius: var(--radius-xs); background: var(--bg-input); color: var(--text-secondary); }
.status-note-display { font-size: 0.8125rem; padding: 6px 10px; background: rgba(255,255,255,0.05); border-radius: var(--radius-sm); margin-bottom: 8px; }
.report-footer-row { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.ur-count-badge { font-size: 0.6875rem; padding: 2px 8px; border-radius: var(--radius-md); background: rgba(255,107,107,0.2); color: var(--danger-light); margin-left: 8px; }
.evidence-box { background: rgba(0,0,0,0.2); border-radius: var(--radius-sm); padding: 10px 12px; margin-top: 6px; }
.evidence-pre { font-size: 0.75rem; line-height: 1.6; color: var(--text-secondary); white-space: pre-wrap; word-break: break-word; margin: 0; font-family: inherit; max-height: 200px; overflow-y: auto; }

.md-editor { margin: 10px 0; border: 1px solid var(--border-strong); border-radius: var(--radius-md); overflow: hidden; }
.md-toolbar { display: flex; flex-wrap: wrap; gap: 2px; padding: 6px 8px; background: var(--bg-card); border-bottom: 1px solid var(--border); }
.md-btn { background: none; border: none; color: var(--text-secondary); padding: 5px 9px; font-size: 0.8125rem; cursor: pointer; border-radius: var(--radius-sm); font-weight: 600; }
.md-btn:hover { background: var(--bg-input-focus); color: var(--text-primary); }
.md-btn.active { background: color-mix(in srgb, var(--accent-1) 30%, transparent); color: var(--text-link); }
.md-spacer { flex: 1; }
.md-editor-body { display: flex; min-width: 0; }
.md-editor-body textarea { flex: 1; border: none; background: var(--bg-input); color: var(--text-primary); padding: 12px; font-size: 0.875rem; line-height: 1.6; resize: vertical; min-height: 150px; font-family: 'SF Mono', monospace; }
.md-preview { flex: 1; padding: 12px; border-left: 1px solid var(--border); overflow-y: auto; max-height: 300px; min-height: 150px; }

.markdown-body { font-size: 0.9375rem; line-height: 1.7; color: var(--text-primary); }
.markdown-body h1, .markdown-body h2, .markdown-body h3 { margin: 10px 0 6px; color: var(--text-primary); }
.markdown-body code { background: rgba(255,255,255,0.1); padding: 2px 6px; border-radius: var(--radius-xs); font-size: 0.8125rem; }
.markdown-body pre { background: rgba(0,0,0,0.3); padding: 12px; border-radius: var(--radius-sm); overflow-x: auto; }
.markdown-body a { color: var(--text-link); text-decoration: underline; }
.markdown-body strong { color: var(--text-primary); }

/* 墙资料编辑。
   注意 .section 只有 margin-bottom、没有 padding —— 直接套 .glass 会让内容贴住
   卡片边缘，所以这里不用 .section，自己给足内边距。 */
.wall-edit {
  max-width: 720px;              /* 面板本身很宽，卡片限宽才不会左右各留一大片空白 */
  margin-top: 20px;
  padding: 18px 20px 20px;
  border-radius: var(--radius-lg);
}
.wall-edit-head {
  display: flex; align-items: center; justify-content: space-between;
  gap: 12px; flex-wrap: wrap;
  padding-bottom: 12px; margin-bottom: 14px;
  border-bottom: 1px solid var(--border);
}
.wall-edit-head h3 { font-size: 1rem; margin: 0; }
.wall-edit-actions { display: flex; gap: 10px; flex-shrink: 0; }

.wall-edit-body { display: flex; flex-direction: column; gap: 16px; }

.wf-field { display: block; position: relative; }
.wf-label { display: block; font-size: 0.8125rem; color: var(--text-muted); margin-bottom: 6px; }
.wf-field textarea {
  display: block; width: 100%; padding: 10px 12px;
  border-radius: var(--radius-sm); border: 1px solid var(--border-strong);
  background: var(--bg-input); color: var(--text-primary);
  font-size: 0.875rem; line-height: 1.7; font-family: inherit;
  resize: vertical; min-height: 90px;
  transition: border-color 0.2s var(--ease), box-shadow 0.2s var(--ease);
}
.wf-field textarea:focus {
  outline: none; border-color: var(--accent-1);
  box-shadow: 0 0 0 3px var(--focus-ring);
}
.wf-count {
  display: block; text-align: right; margin-top: 5px;
  font-size: 0.75rem; color: var(--text-muted); font-variant-numeric: tabular-nums;
}
.wf-count.near { color: var(--accent-1); }

/* 复选框配一行说明。原来只有「加入需要审批」六个字，
   关掉它到底会发生什么全靠猜。 */
.wf-check {
  display: flex; align-items: flex-start; gap: 10px; cursor: pointer;
  padding: 12px 14px; border-radius: var(--radius-sm);
  background: var(--bg-input); border: 1px solid var(--border);
}
.wf-check:hover { border-color: var(--border-strong); }
.wf-check input { margin-top: 3px; flex-shrink: 0; }
.wf-check-title { display: block; font-size: 0.875rem; }
.wf-check-hint { display: block; font-size: 0.75rem; color: var(--text-muted); line-height: 1.6; margin-top: 3px; }

@media (max-width: 640px) {
  .wall-edit { padding: 14px 14px 16px; }
  .wall-edit-actions { width: 100%; }
  .wall-edit-actions .btn { flex: 1; }
}

/* 公告作用域 */
.ann-scope .wall-select {
  padding: 4px 8px; border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong); background: var(--bg-input); color: var(--text-primary);
}

/* 弹窗头部与关闭按钮。
   这三个类之前只在模板里用了却没定义 —— 裸 <button> 会套用浏览器默认的
   ButtonFace（浅灰近白方块），而且 header 没有 flex 布局，关闭按钮也就不靠右。 */
.modal-header {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding-bottom: 12px; margin-bottom: 14px; border-bottom: 1px solid var(--border);
}
.modal-header h3 { font-size: 1.0625rem; margin: 0; flex: 1; min-width: 0; }
.close-btn {
  flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
  width: 30px; height: 30px; padding: 0; cursor: pointer;
  background: transparent; border: none; border-radius: var(--radius-sm);
  color: var(--text-muted);
  transition: background 0.2s var(--ease), color 0.2s var(--ease);
}
.close-btn:hover { background: var(--bg-card-hover); color: var(--text-primary); }
.modal-body { padding: 0; }

/* 权限编辑 */
.perm-modal { max-width: 820px; width: 94vw; }
.perm-modal .modal-body { max-height: 68vh; overflow-y: auto; }
.perm-scope-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.perm-scope-row .wall-select {
  padding: 5px 9px; border-radius: var(--radius-sm);
  border: 1px solid var(--border-strong); background: var(--bg-input); color: var(--text-primary);
}
.perm-role-hint { font-size: 0.75rem; line-height: 1.6; }

/* 工具条：搜索 + 只看已修改 + 计数 + 一键还原 */
/* 刻意不做 position: sticky —— 弹窗本体是半透明玻璃，且亮暗主题各有一套
   .glass-strong 覆盖，粘性工具条无论填什么底色都会在某个主题下透出下方内容。
   分组默认收起后工具条本来就在首屏，不需要跟随滚动。 */
.perm-toolbar {
  display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  padding: 2px 0 10px; margin-bottom: 6px; border-bottom: 1px solid var(--border);
}
.perm-search {
  flex: 1; min-width: 160px; padding: 6px 10px; font-size: 0.8125rem;
  border-radius: var(--radius-sm); border: 1px solid var(--border-strong);
  background: var(--bg-input); color: var(--text-primary);
}
.perm-toggle { font-size: 0.75rem; color: var(--text-secondary); display: inline-flex; align-items: center; gap: 4px; cursor: pointer; white-space: nowrap; }
.perm-summary { font-size: 0.75rem; color: var(--text-muted); white-space: nowrap; }
.perm-summary.dirty { color: var(--accent-1); font-weight: 600; }
.perm-reset {
  font-size: 0.75rem; padding: 4px 9px; cursor: pointer; white-space: nowrap;
  border-radius: var(--radius-pill); border: 1px solid var(--border-strong);
  background: transparent; color: var(--text-secondary);
}
.perm-reset:hover { background: var(--bg-card-hover); color: var(--text-primary); }
.perm-empty { padding: 20px 0; text-align: center; font-size: 0.8125rem; }

/* 分组：默认收起，点标题展开 */
.perm-group { margin-bottom: 6px; }
.perm-group-head {
  width: 100%; display: flex; align-items: center; gap: 8px;
  padding: 9px 10px; cursor: pointer; text-align: left;
  border: 1px solid var(--border); border-radius: var(--radius-sm);
  background: var(--bg-input); color: var(--text-primary);
  font-size: 0.875rem; font-weight: 600;
  transition: background 0.2s var(--ease), border-color 0.2s var(--ease);
}
.perm-group-head:hover { background: var(--bg-card-hover); border-color: var(--border-strong); }
.perm-caret { flex-shrink: 0; transition: transform 0.2s var(--ease); }
.perm-caret.open { transform: rotate(90deg); }
.perm-group-name { flex: 1; }
.perm-group-count {
  font-size: 0.6875rem; font-weight: 500; color: var(--text-muted);
  padding: 1px 7px; border-radius: var(--radius-pill); background: var(--bg-card-hover);
}
.perm-group-changed {
  font-size: 0.6875rem; font-weight: 600; color: #fff;
  padding: 1px 7px; border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--accent-1) 70%, transparent);
}
.perm-group-body { padding: 2px 4px 6px; }

.perm-row {
  display: flex; justify-content: space-between; align-items: center;
  gap: 12px; padding: 8px 6px;
}
.perm-row + .perm-row { border-top: 1px solid var(--border); }
.perm-name { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.perm-label { font-size: 0.875rem; }
.perm-key { font-size: 0.6875rem; color: var(--text-muted); background: var(--bg-input); padding: 1px 5px; border-radius: 3px; }

/* 三态分段控件。比三个 radio 紧凑，选中态用填充色而不是描边，
   授予/拒绝各自带语义色，扫一眼就能看出哪些被改过。 */
.seg {
  display: inline-flex; flex-shrink: 0; overflow: hidden;
  border-radius: var(--radius-pill); border: 1px solid var(--border-strong);
  background: var(--bg-input);
}
.seg-btn {
  border: none; background: transparent; cursor: pointer;
  padding: 5px 12px; font-size: 0.75rem; line-height: 1.3;
  color: var(--text-secondary); white-space: nowrap;
  display: inline-flex; align-items: baseline; gap: 3px;
  transition: background 0.15s var(--ease), color 0.15s var(--ease);
}
.seg-btn + .seg-btn { border-left: 1px solid var(--border); }
.seg-btn small { font-size: 0.625rem; opacity: 0.65; }
.seg-btn:hover:not(.active) { background: var(--bg-card-hover); color: var(--text-primary); }
.seg-btn.active { color: #fff; font-weight: 600; background: rgba(140, 140, 160, 0.55); }
.seg-btn.seg-grant.active { background: var(--success-fill); }
.seg-btn.seg-deny.active { background: var(--danger-fill); }

@media (max-width: 640px) {
  .perm-row { align-items: flex-start; flex-direction: column; gap: 8px; }
  .seg { width: 100%; }
  .seg-btn { flex: 1; justify-content: center; }
  .perm-toolbar { gap: 8px; }
}

/* ===== 数据库管理面板 ===== */
.mono { font-family: 'SF Mono', Consolas, monospace; }
.db-sub-title { font-size: 0.875rem; font-weight: 700; color: var(--text-primary); margin: 22px 0 10px; }
.db-sub-title.danger { color: var(--danger-light, #ff8a8a); }
.db-toolbar { display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.table-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: var(--radius-md, 10px); }
.admin-table { width: 100%; border-collapse: collapse; min-width: 480px; }
.admin-table th, .admin-table td { padding: 9px 12px; text-align: left; font-size: 0.8125rem; border-bottom: 1px solid var(--border); }
.admin-table th { color: var(--text-muted); font-size: 0.6875rem; text-transform: uppercase; letter-spacing: 0.4px; white-space: nowrap; }
.admin-table tbody tr:last-child td { border-bottom: none; }
.admin-table tbody tr:hover { background: var(--bg-card-hover, rgba(255,255,255,0.04)); }

.wl-mode-row { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; flex-wrap: wrap; }
.wl-tags { display: flex; flex-wrap: wrap; gap: 8px; margin: 6px 0 12px; }
.wl-tag { display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 999px;
  background: var(--accent-soft); border: 1px solid var(--accent-line); font-size: 0.75rem; }
.wl-tag-x { background: none; border: none; color: var(--text-muted); cursor: pointer; font-size: 0.875rem;
  padding: 0; line-height: 1; }
.wl-tag-x:hover { color: var(--danger-light, #ff8a8a); }
.wl-add-row { display: flex; gap: 8px; flex-wrap: wrap; }
.wl-input { flex: 1; min-width: 200px; }

.danger-zone { margin-top: 26px; padding: 18px; border: 1px solid rgba(255, 107, 107, 0.4);
  border-radius: var(--radius-lg, 14px); background: rgba(255, 107, 107, 0.08); }
.wipe-code { font-size: 1.875rem; letter-spacing: 10px; font-weight: 800; color: var(--warning, #ffd166);
  text-align: center; padding: 10px 0 6px; user-select: all; }
.wipe-exec-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.wipe-input { width: 200px; letter-spacing: 4px; text-transform: uppercase; }
.wall-delete-overlay { padding: 16px; }
.modal.wall-delete-modal { display: flex; flex-direction: column; width: 100%; max-width: 620px; max-height: calc(100dvh - 32px); overflow: hidden; }
.wall-delete-modal .modal-header { flex-shrink: 0; margin-bottom: 16px; }
.wall-delete-content { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 2px; overflow-wrap: anywhere; }
.wall-delete-warning { padding: 14px; border: 2px solid var(--danger); border-radius: var(--radius-sm); background: var(--danger-fill, rgba(255, 107, 107, 0.1)); margin-bottom: 16px; }
.wall-delete-warning strong, .wall-delete-error { color: var(--danger); }
.wall-delete-warning p { margin: 8px 0 0; }
.wall-delete-error { margin: 10px 0; }
.wall-delete-counts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; margin: 12px 0; }
.wall-delete-counts > div { display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
.wall-delete-counts dd { margin: 0; font-weight: 700; font-variant-numeric: tabular-nums; }
.wall-delete-note { font-size: 0.8125rem; margin: 12px 0; }
.wall-delete-fields { border: 0; padding: 0; margin: 16px 0; min-width: 0; }
.wall-delete-name { font-weight: 700; white-space: pre-wrap; margin: 8px 0; user-select: all; }
.wall-delete-ack { display: flex; align-items: flex-start; gap: 10px; padding: 10px 0; cursor: pointer; }
.wall-delete-ack input { flex-shrink: 0; margin-top: 4px; width: 20px; height: 20px; }
.wall-delete-modal .btn, .wall-delete-modal .close-btn, .wall-delete-modal input:not([type="checkbox"]), .wall-delete-trigger { min-height: 44px; }
.wall-delete-modal .close-btn { min-width: 44px; }
.wall-delete-modal input:not([type="checkbox"]) { font-size: 1rem; }
.wall-delete-actions { flex-shrink: 0; flex-wrap: wrap; border-top: 1px solid var(--border); padding-top: 12px; }
.wall-delete-actions .btn { flex: 1 1 160px; }
.wall-delete-modal :focus-visible { outline: 2px solid var(--accent-1); outline-offset: 2px; }
.admin-panel { min-width: 0; }
.modal { max-height: 88dvh; overflow-y: auto; }
.side-item { min-height: 44px; }
.perm-key, .report-content, .ann-body { overflow-wrap: anywhere; }
.seg-btn { min-height: 40px; }
@media (max-width: 640px) {
  .admin-layout { min-width: 0; }
  .admin-panel .glass { max-width: 100%; }
  .modal { padding: 20px 16px; }
  .stat-value { font-size: 1.75rem; }
}
</style>
