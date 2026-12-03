import { createRouter, createWebHistory } from 'vue-router'
import { useUserStore } from '../stores/user'
import { useWallStore } from '../stores/wall'
import api, { restoreSession } from '../api'

// 只缓存正式初始化；临时状态在后端重启后失效。
let setupStatus = null
async function ensureSetupChecked() {
  if (setupStatus) return setupStatus
  try {
    const { data } = await api.get('/setup/status')
    if (data.initialized) setupStatus = data
    return data
  } catch { return { initialized: true } } // 网络错误时保留表单，下次导航重新检查
}

export function resetSetupCheck() { setupStatus = null }

const routes = [
  { path: '/', name: 'Home', component: () => import('../views/Home.vue'), meta: { auth: true, wall: true } },
  { path: '/login', name: 'Login', component: () => import('../views/Login.vue'), meta: { guest: true } },
  { path: '/register', name: 'Register', component: () => import('../views/Register.vue'), meta: { guest: true } },
  { path: '/walls', name: 'WallSelect', component: () => import('../views/WallSelect.vue'), meta: { auth: true } },
  { path: '/walls/manage', name: 'WallManagement', component: () => import('../views/WallManagement.vue'), meta: { auth: true, independentWallScope: true } },
  { path: '/profile', name: 'Profile', component: () => import('../views/Profile.vue'), meta: { auth: true } },
  { path: '/bookmarks', name: 'Bookmarks', component: () => import('../views/Bookmarks.vue'), meta: { auth: true } },
  { path: '/settings', name: 'Settings', component: () => import('../views/Settings.vue'), meta: { auth: true } },
  { path: '/search', name: 'Search', component: () => import('../views/Search.vue'), meta: { auth: true, wall: true } },
  { path: '/banned', name: 'Banned', component: () => import('../views/Banned.vue') },
  { path: '/user/:id', name: 'ProfileView', component: () => import('../views/ProfileView.vue'), meta: { auth: true } },
  { path: '/chat', name: 'Chat', component: () => import('../views/Chat.vue'), meta: { auth: true } },
  { path: '/friends/search', name: 'FriendSearch', component: () => import('../views/FindFriends.vue'), meta: { auth: true } },
  { path: '/friends/discover', name: 'FriendDiscover', component: () => import('../views/FindFriends.vue'), meta: { auth: true, wall: true } },
  { path: '/chat/:id', name: 'ChatRoom', component: () => import('../views/ChatRoom.vue'), meta: { auth: true } },
  { path: '/post/create', name: 'CreatePost', component: () => import('../views/CreatePost.vue'), meta: { auth: true, wall: true } },
  { path: '/post/:id', name: 'PostDetail', component: () => import('../views/PostDetail.vue'), meta: { auth: true, wall: true } },
  { path: '/inbox', name: 'Inbox', component: () => import('../views/Inbox.vue'), meta: { auth: true } },
  { path: '/confession/write', name: 'WriteConfession', component: () => import('../views/WriteConfession.vue'), meta: { auth: true, wall: true } },
  { path: '/statistics', name: 'ConfessionStats', component: () => import('../views/ConfessionStats.vue'), meta: { auth: true } },
  { path: '/votes', name: 'Votes', component: () => import('../views/Votes.vue'), meta: { auth: true, wall: true } },
  { path: '/vote/create', name: 'CreateVote', component: () => import('../views/CreateVote.vue'), meta: { auth: true, wall: true } },
  { path: '/vote/:id', name: 'VoteDetail', component: () => import('../views/VoteDetail.vue'), meta: { auth: true, wall: true } },
  { path: '/wall/manage', name: 'WallManage', component: () => import('../views/Admin.vue'), props: { wallMode: true }, meta: { auth: true, wall: true } },
  { path: '/admin', name: 'Admin', component: () => import('../views/Admin.vue'), meta: { auth: true, admin: true } },
  { path: '/help/counseling', name: 'HelpCounseling', component: () => import('../views/HelpCounseling.vue'), meta: { auth: true, wall: true } },
  { path: '/help/report', name: 'ReportForm', component: () => import('../views/ReportForm.vue'), meta: { auth: true, wall: true } },
  { path: '/report/status/:code', name: 'ReportStatus', component: () => import('../views/ReportStatus.vue'), meta: { auth: true } },
  { path: '/bug-report', name: 'BugReport', component: () => import('../views/BugReport.vue'), meta: { auth: true } },
  { path: '/tree-hole/chat/:conversationId', name: 'TreeHoleChat', component: () => import('../views/TreeHoleChat.vue'), meta: { auth: true, wall: true } },
  { path: '/tree-hole/list', name: 'TreeHoleConversations', component: () => import('../views/TreeHoleConversations.vue'), meta: { auth: true, wall: true } },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, from, savedPosition) {
    // Back/forward returns to the reading position of the cached feed.
    if (savedPosition) return { ...savedPosition, behavior: 'instant' }
    // Query changes drive filters and search; they should not jump the page.
    if (to.path === from.path) return false
    return { left: 0, top: 0, behavior: 'instant' }
  },
})

const routeTitles = {
  Home: '校园动态', Login: '登录', Register: '注册', WallSelect: '我的校园墙',
  WallManagement: '集中管理校园墙', Profile: '个人资料', Bookmarks: '我的收藏',
  Settings: '设置', Search: '搜索', Banned: '账号状态', ProfileView: '用户主页',
  Chat: '聊天', FriendSearch: '查找好友', FriendDiscover: '发现好友', ChatRoom: '私信',
  CreatePost: '发布动态', PostDetail: '动态详情', Inbox: '收件箱',
  WriteConfession: '写表白信', ConfessionStats: '统计信息', Votes: '校园投票',
  CreateVote: '发起投票', VoteDetail: '投票详情', WallManage: '校园墙管理',
  Admin: '管理后台', HelpCounseling: '倾诉', ReportForm: '安全举报',
  ReportStatus: '举报进度', BugReport: '问题反馈', TreeHoleChat: '树洞对话',
  TreeHoleConversations: '树洞会话',
}
router.afterEach((to, from, failure) => {
  if (failure) return
  const title = routeTitles[to.name]
  document.title = title ? `${title} · 校园墙` : '校园墙'
})

router.beforeEach(async (to, from, next) => {
  const userStore = useUserStore()
  const wallStore = useWallStore()
  // 首次导航先尝试持久 Cookie，再恢复账户/权限。
  try { await restoreSession() } catch { /* 暂时断网时保留登录页面，后续导航可重试。 */ }
  if (userStore.isLoggedIn && !userStore.user && to.path !== '/banned') await userStore.fetchUser()

  // 未正式初始化时，仅已登录的临时会话可以进入站点。
  const { initialized, temporary } = await ensureSetupChecked()
  if (!initialized && !(temporary && userStore.isLoggedIn) && to.path !== '/login') {
    return next('/login')
  }

  if (to.meta.auth && !userStore.isLoggedIn) {
    return next({ path: '/login', query: { redirect: to.fullPath } })
  }
  if (to.meta.guest && userStore.isLoggedIn) {
    return next('/')
  }
  if (to.meta.admin && !userStore.canAccessAdmin) {
    // 仅有墙内权限的账号转入独立墙管理，保留旧链接中的面板定位。
    return next({ path: '/wall/manage', query: to.query, replace: true })
  }
  // 需要校园墙上下文的页面：确保已加载墙列表且已选墙
  if (to.meta.wall && userStore.isLoggedIn) {
    if (!wallStore.loaded) {
      try { await wallStore.fetchMyWalls() } catch {}
    }
    if (!wallStore.currentWall) {
      return next('/walls')
    }
  }
  next()
})

export function safeLoginRedirect(value, fallback = '/') {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback
  const target = router.resolve(value)
  if (!target.matched.length || target.meta.guest || target.path === '/banned') return fallback
  return target.fullPath
}

export default router
