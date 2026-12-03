<script setup>
import { ref, computed, onMounted, nextTick } from 'vue'
import { isNavigationFailure, useRoute, useRouter } from 'vue-router'
import { useUserStore } from '../stores/user'
import { useWallStore } from '../stores/wall'
import { useSettingsStore } from '../stores/settings'
import { resetSetupCheck, safeLoginRedirect } from '../router'
import { useToast } from '../composables/useToast'
import LoadingState from '../components/LoadingState.vue'
import { focusIfActive } from '../utils/focus.js'
import api, { getApiErrorMessage, getUsernameError, getPasswordError } from '../api'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()
const wallStore = useWallStore()
const settingsStore = useSettingsStore()
const toast = useToast()
const checkingSetup = ref(true)
const needsSetup = ref(false)
const setupError = ref('')
const error = ref('')
const fieldErrors = ref({})
const formElement = ref(null)
const submitError = ref(null)
const username = ref('')
const password = ref('')
const passwordVisible = ref(false)
const setupPasswordVisible = ref(false)
const loading = ref(false)
const setupForm = ref({ username: '', password: '', nickname: '', wall_name: '', wall_description: '' })
const setupLoading = ref(false)
const temporaryActive = ref(false)
const testAvailable = ref(false)
const startingTest = ref(false)
const authLoading = computed(() => loading.value || setupLoading.value || startingTest.value)
const transitionLabel = ref('正在登录并加载权限…')
const createdSetupSession = ref(null)
const createdTestSession = ref(null)
let setupSessionAccepted = false

async function checkSetup() {
  checkingSetup.value = true
  setupError.value = ''
  testAvailable.value = false
  try {
    const { data } = await api.get('/setup/status')
    temporaryActive.value = data.temporary === true
    needsSetup.value = !data.initialized && !temporaryActive.value
    testAvailable.value = needsSetup.value && data.testAvailable === true
  } catch (e) { setupError.value = getApiErrorMessage(e, '无法检查系统状态，请重试') }
  finally { checkingSetup.value = false }
}

async function focusError() {
  await nextTick()
  formElement.value?.querySelector('[aria-invalid="true"]')?.focus()
}

async function focusSubmitError() {
  if (!error.value) return
  await nextTick()
  focusIfActive(submitError.value)
}

async function finishLogin(redirect = route.query.redirect) {
  transitionLabel.value = '正在准备校园墙与个人设置…'
  const [, settingsLoaded] = await Promise.all([wallStore.fetchMyWalls(), settingsStore.loadSettings()])
  if (!userStore.isLoggedIn) {
    error.value = '登录状态已变化，请重新登录'
    return false
  }
  if (wallStore.loadError || settingsLoaded === false) {
    error.value = wallStore.loadError || settingsStore.saveError || '个人设置加载失败，请重试'
    return false
  }
  const fallback = wallStore.hasWall ? '/' : '/walls'
  transitionLabel.value = '正在进入校园墙…'
  const failure = await router.replace(safeLoginRedirect(redirect, fallback))
  if (isNavigationFailure(failure)) {
    error.value = '暂时无法进入校园墙，请重试'
    return false
  }
  return true
}

async function finishSetup(session, redirect) {
  if (!setupSessionAccepted) {
    userStore.acceptSession(session)
    wallStore.setCurrentWall(session.wall.id)
    resetSetupCheck()
    setupSessionAccepted = true
  }
  transitionLabel.value = '正在加载账号权限…'
  await userStore.fetchPermissions()
  return finishLogin(redirect)
}

async function handleSetup() {
  if (authLoading.value || temporaryActive.value) return
  const f = setupForm.value
  fieldErrors.value = { username: getUsernameError(f.username), password: getPasswordError(f.password),
    wall_name: f.wall_name.trim().length < 2 || f.wall_name.trim().length > 30 ? '校园墙名称需要 2–30 个字符' : '' }
  if (Object.values(fieldErrors.value).some(Boolean)) { await focusError(); return }
  setupLoading.value = true
  transitionLabel.value = '正在创建管理员与校园墙…'
  error.value = ''
  try {
    if (!createdSetupSession.value) {
      const { data } = await api.post('/setup', { ...f, username: f.username.trim(), nickname: f.nickname.trim(), wall_name: f.wall_name.trim(), wall_description: f.wall_description.trim() })
      createdSetupSession.value = data
    }
    if (await finishSetup(createdSetupSession.value)) toast.success('首次设置已完成')
  } catch (e) {
    error.value = getApiErrorMessage(e, '初始化失败，请重试')
    if (e.response?.status === 409) await checkSetup()
  } finally {
    setupLoading.value = false
    await focusSubmitError()
  }
}

async function handleTest() {
  if (!testAvailable.value || authLoading.value) return
  startingTest.value = true
  transitionLabel.value = '正在创建临时账号与测试墙…'
  error.value = ''
  try {
    if (!createdTestSession.value) {
      const { data } = await api.post('/setup', { temporary: true })
      createdTestSession.value = data
    }
    if (await finishSetup(createdTestSession.value, '/')) toast.success('已进入一次性测试，停止后端后数据将清除')
  } catch (e) {
    error.value = getApiErrorMessage(e, '无法开始一次性测试，请重试')
    if ([403, 409].includes(e.response?.status)) await checkSetup()
  } finally {
    startingTest.value = false
    await focusSubmitError()
  }
}

async function handleLogin() {
  if (authLoading.value) return
  fieldErrors.value = { username: getUsernameError(username.value), password: getPasswordError(password.value, { login: true }) }
  if (Object.values(fieldErrors.value).some(Boolean)) { await focusError(); return }
  loading.value = true
  transitionLabel.value = '正在登录并加载权限…'
  error.value = ''
  try { await userStore.login(username.value, password.value); await finishLogin() }
  catch (e) { error.value = getApiErrorMessage(e, '登录失败，请重试') }
  finally {
    loading.value = false
    await focusSubmitError()
  }
}

onMounted(checkSetup)
</script>

<template>
  <section class="auth-page" aria-labelledby="auth-title" :aria-busy="checkingSetup || authLoading">
    <div class="auth-shell glass-strong" :class="{ 'auth-shell-setup': needsSetup && !checkingSetup }">
      <div class="auth-story">
        <div class="auth-brand">
          <span class="auth-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none"><path d="M5 7.5A2.5 2.5 0 0 1 7.5 5H24.5A2.5 2.5 0 0 1 27 7.5V21.5A2.5 2.5 0 0 1 24.5 24H13L7 28V24A2 2 0 0 1 5 22V7.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M11 11H21M11 16H17" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
          </span>
          <span>校园墙<small>CAMPUS WALL</small></span>
        </div>
        <div class="auth-story-copy">
          <p class="story-kicker"><span aria-hidden="true"></span> 你的校园，正在发生</p>
          <p class="story-title">让每个小瞬间，<br>在校园里<em>有回响。</em></p>
          <p class="story-description">分享日常，遇见同频的人。<br>那些想说的话，这里总有一个位置。</p>
        </div>
        <div class="story-board" aria-hidden="true">
          <div class="story-orbit"></div>
          <div class="moment-card">
            <div class="moment-picture"><span class="moment-sun"></span><span class="moment-building building-one"></span><span class="moment-building building-two"></span><span class="moment-building building-three"></span><span class="moment-picture-label">日落收集计划</span></div>
            <div class="moment-caption"><span class="moment-avatar">光</span><div><strong>今天的晚霞，分你一半。</strong><span>校园日常 · 记录每一份小美好</span></div><svg viewBox="0 0 24 24" fill="none"><path d="M20 5.5C17.5 3 14 4 12 6.5 10 4 6.5 3 4 5.5 1 8.5 3 12 5 14l7 7 7-7c2-2 4-5.5 1-8.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></div>
          </div>
          <div class="story-note"><span class="note-symbol">“</span><span>总有人，<br>懂你的奇奇怪怪。</span><span class="note-spark">✳</span></div>
          <span class="story-sticker">把生活，贴在这里 ↗</span>
        </div>
        <div class="story-footer"><span class="story-footer-line"></span><span>记录 · 相遇 · 连接</span><span class="story-footer-index" aria-hidden="true">01 / ∞</span></div>
      </div>

      <div class="auth-panel">
        <div v-if="checkingSetup" class="auth-card auth-transition">
          <p class="auth-eyebrow">连接校园生活</p>
          <h1 id="auth-title">正在检查系统状态</h1>
          <LoadingState label="正在检查系统状态…" :size="64" />
          <p class="auth-transition-note">稍等片刻，准备好就出发。</p>
        </div>
        <div v-else-if="authLoading" class="auth-card auth-transition">
          <p class="auth-eyebrow">即将遇见校园里的新鲜事</p>
          <h1 id="auth-title">正在进入校园墙</h1>
          <LoadingState :label="transitionLabel" :size="64" />
          <p class="auth-transition-note">正在为你准备熟悉的校园角落。</p>
        </div>
        <div v-else class="auth-card" :class="{ 'setup-card': needsSetup }">
          <p class="auth-eyebrow"><span aria-hidden="true"></span>{{ needsSetup ? '美好的社区，从这里开始' : '很高兴，再次遇见你' }}</p>
          <h1 id="auth-title">{{ temporaryActive ? '一次性测试进行中' : needsSetup ? '开启你的校园社区' : '欢迎回来' }}<span v-if="!temporaryActive && !needsSetup" class="title-dot" aria-hidden="true">.</span></h1>
          <p v-if="temporaryActive" class="auth-intro text-muted">临时账号没有密码，退出登录后无法重新登录。重启后端服务可重新测试或正式初始化。</p>
          <p v-else class="auth-intro text-muted">{{ needsSetup ? '创建管理员账号与第一个校园墙，让连接从此刻发生。' : '登录校园墙，接着分享你的校园生活。' }}</p>
          <div v-if="setupError" class="form-notice" role="alert"><strong>连接暂时遇到问题</strong><span>{{ setupError }}</span><button type="button" class="text-action" @click="checkSetup">重新检查 <span aria-hidden="true">↗</span></button></div>
          <div v-if="error" ref="submitError" class="form-notice" role="alert" tabindex="-1"><strong>暂时没能完成这一步</strong><span>{{ error }}</span></div>
          <form v-if="needsSetup" ref="formElement" novalidate :aria-busy="setupLoading" @submit.prevent="handleSetup">
            <fieldset :disabled="setupLoading || startingTest">
              <legend><span class="fieldset-index" aria-hidden="true">01</span> 超级管理员账号</legend>
              <div class="form-group"><label for="setup-username">用户名</label><input id="setup-username" v-model="setupForm.username" autocomplete="username" autocapitalize="none" :spellcheck="false" maxlength="20" placeholder="为你的账号起个名字" required :aria-invalid="!!fieldErrors.username" aria-describedby="setup-username-help" /><p id="setup-username-help" class="field-help" :class="{ 'field-error': fieldErrors.username }">{{ fieldErrors.username || '3–20 个字符，登录时使用' }}</p></div>
              <div class="form-group"><label for="setup-nickname">昵称 <span class="optional-label">可选</span></label><input id="setup-nickname" v-model="setupForm.nickname" autocomplete="nickname" maxlength="30" placeholder="希望大家怎么称呼你" /></div>
              <div class="form-group"><label for="setup-password">密码</label><div class="password-control"><input id="setup-password" v-model="setupForm.password" :type="setupPasswordVisible ? 'text' : 'password'" autocomplete="new-password" maxlength="1024" placeholder="设置你的登录密码" required :aria-invalid="!!fieldErrors.password" aria-describedby="setup-password-help" /><button type="button" class="password-toggle" :aria-label="setupPasswordVisible ? '隐藏密码' : '显示密码'" :aria-pressed="setupPasswordVisible" aria-controls="setup-password" @click="setupPasswordVisible = !setupPasswordVisible">{{ setupPasswordVisible ? '隐藏' : '显示' }}</button></div><p id="setup-password-help" class="field-help" :class="{ 'field-error': fieldErrors.password }">{{ fieldErrors.password || '至少 6 个字符，支持粘贴与密码管理器' }}</p></div>
            </fieldset>
            <fieldset :disabled="setupLoading || startingTest">
              <legend><span class="fieldset-index" aria-hidden="true">02</span> 第一个校园墙</legend>
              <div class="form-group"><label for="setup-wall">校园墙名称</label><input id="setup-wall" v-model="setupForm.wall_name" maxlength="30" placeholder="为这个校园角落命名" required :aria-invalid="!!fieldErrors.wall_name" aria-describedby="setup-wall-error" /><p v-if="fieldErrors.wall_name" id="setup-wall-error" class="field-help field-error">{{ fieldErrors.wall_name }}</p></div>
              <div class="form-group"><label for="setup-description">简介 <span class="optional-label">可选</span></label><textarea id="setup-description" v-model="setupForm.wall_description" maxlength="500" rows="2" placeholder="一句话，介绍你们的校园墙"></textarea></div>
            </fieldset>
            <button type="submit" class="btn btn-primary auth-submit" :disabled="setupLoading || startingTest"><span>{{ createdSetupSession ? '重试进入校园墙' : '完成设置并进入' }}</span><span class="submit-arrow" aria-hidden="true">→</span></button>
            <p class="auth-footnote text-muted">你将成为超级管理员和第一个校园墙的墙主。</p>
          </form>
          <form v-else-if="!temporaryActive" ref="formElement" class="login-form" novalidate :aria-busy="loading" @submit.prevent="handleLogin">
            <div class="form-group"><label for="login-username">用户名</label><input id="login-username" v-model="username" name="username" autocomplete="username" autocapitalize="none" :spellcheck="false" maxlength="20" placeholder="输入你的用户名" required :aria-invalid="!!fieldErrors.username" aria-describedby="login-username-help" /><p id="login-username-help" class="field-help" :class="{ 'field-error': fieldErrors.username }">{{ fieldErrors.username || '使用注册时设置的用户名' }}</p></div>
            <div class="form-group"><label for="login-password">密码</label><div class="password-control"><input id="login-password" v-model="password" name="password" :type="passwordVisible ? 'text' : 'password'" autocomplete="current-password" maxlength="1024" placeholder="输入你的密码" required :aria-invalid="!!fieldErrors.password" aria-describedby="login-password-help" /><button type="button" class="password-toggle" :aria-label="passwordVisible ? '隐藏密码' : '显示密码'" :aria-pressed="passwordVisible" aria-controls="login-password" @click="passwordVisible = !passwordVisible">{{ passwordVisible ? '隐藏' : '显示' }}</button></div><p id="login-password-help" class="field-help" :class="{ 'field-error': fieldErrors.password }">{{ fieldErrors.password || '支持粘贴与密码管理器' }}</p></div>
            <button type="submit" class="btn btn-primary auth-submit" :disabled="loading"><span>登录校园墙</span><span class="submit-arrow" aria-hidden="true">→</span></button>
            <p class="auth-footer"><span class="text-muted">还没有账号？</span> <router-link :to="{ path: '/register', query: route.query.redirect ? { redirect: route.query.redirect } : {} }">创建账号 <span aria-hidden="true">↗</span></router-link></p>
          </form>
          <button v-else-if="!setupError" type="button" class="text-action" @click="checkSetup">重新检查系统状态 <span aria-hidden="true">↗</span></button>
          <section v-if="testAvailable" class="test-entry" aria-labelledby="test-title" :aria-busy="startingTest">
            <h2 id="test-title">先逛逛，再决定 <span>一次性测试</span></h2>
            <p id="test-description" class="text-muted">无需密码，使用临时账号进入测试墙。不支持上传图片。停止后端服务后，测试数据会自动清除。</p>
            <button type="button" class="btn btn-secondary auth-submit" aria-describedby="test-description" :disabled="setupLoading || startingTest" @click="handleTest">{{ createdTestSession ? '重试进入测试墙' : '进入一次性测试' }}<span aria-hidden="true">↗</span></button>
          </section>
          <p v-if="!needsSetup && !temporaryActive" class="auth-panel-footer"><svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.5 13 3.5V7.5C13 10.5 10.5 13 8 14.5 5.5 13 3 10.5 3 7.5V3.5L8 1.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="m5.5 7.5 1.7 1.7 3.3-3.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg> 你的校园生活，由你连接</p>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.auth-page {
  position: relative;
  isolation: isolate;
  display: grid;
  align-items: center;
  min-height: calc(100dvh - 14rem);
  padding: clamp(.5rem, 2vw, 1.5rem) 0;
}
.auth-page::before {
  content: '';
  position: absolute;
  z-index: -1;
  inset: -3rem -1rem;
  background: radial-gradient(ellipse at 12% 25%, color-mix(in srgb, var(--accent-1) 12%, transparent), transparent 58%), radial-gradient(ellipse at 100% 80%, color-mix(in srgb, var(--warning) 8%, transparent), transparent 50%);
  pointer-events: none;
}
.auth-shell {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  width: 100%;
  min-height: 38rem;
  overflow: hidden;
  border-radius: var(--radius-xl);
  background-color: var(--surface-panel);
}
.auth-story {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  padding: 2.5rem 2rem 1.75rem;
  border-right: 1px solid var(--border);
  background: radial-gradient(ellipse at 20% 10%, color-mix(in srgb, var(--accent-1) 16%, transparent), transparent 65%), linear-gradient(155deg, color-mix(in srgb, var(--accent-1) 7%, var(--surface-card-solid)), var(--surface-card-solid));
}
.auth-story::before {
  content: '';
  position: absolute;
  width: 22rem;
  height: 22rem;
  top: -14rem;
  right: -8rem;
  border: 1px solid var(--border-accent);
  border-radius: 50%;
  box-shadow: 0 0 0 3rem color-mix(in srgb, var(--accent-1) 3%, transparent), 0 0 0 6rem color-mix(in srgb, var(--accent-1) 2%, transparent);
  pointer-events: none;
}
.auth-brand { display: flex; align-items: center; gap: .7rem; font-size: 1.15rem; font-weight: 700; line-height: 1.4; letter-spacing: .06em; }
.auth-brand-mark { display: grid; place-items: center; flex: 0 0 2.8rem; height: 2.8rem; color: var(--text-link); background: var(--accent-soft); border: 1px solid var(--border-accent); border-radius: var(--radius-md); }
.auth-brand-mark svg { width: 1.9rem; height: 1.9rem; }
.auth-brand small { display: block; margin-top: .1rem; font-size: .55rem; letter-spacing: .2em; font-weight: 600; color: var(--text-muted); }
.auth-story-copy { position: relative; margin-top: 3.1rem; }
.story-kicker { display: flex; align-items: center; gap: .45rem; color: var(--text-secondary); font-size: .75rem; letter-spacing: .08em; }
.story-kicker > span, .auth-eyebrow > span { width: .35rem; height: .35rem; flex-shrink: 0; border-radius: 50%; background: var(--accent-1); }
.story-title { margin-top: .9rem; font-size: clamp(1.75rem, 3vw, 2.55rem); font-weight: 700; line-height: 1.5; letter-spacing: -.04em; }
.story-title em { color: var(--text-link); font-style: normal; }
.story-description { margin-top: 1rem; color: var(--text-secondary); font-size: .85rem; line-height: 1.95; }
.story-board { position: relative; width: 100%; max-width: 23rem; min-height: 18.8rem; margin: 1.75rem auto .5rem; }
.story-orbit { position: absolute; width: 15rem; height: 15rem; border: 1px dashed var(--accent-line); border-radius: 50%; right: -4.5rem; top: 1rem; transform: rotate(-18deg); }
.moment-card { position: absolute; width: 89%; left: 0; top: 0; transform: rotate(-5deg); padding: .55rem; border: 1px solid var(--border-strong); border-radius: var(--radius-md); background: var(--surface-raised); box-shadow: var(--shadow-md); }
.moment-picture { position: relative; height: 9rem; overflow: hidden; isolation: isolate; border-radius: var(--radius-sm); background: linear-gradient(180deg, #729ba1 0%, #b6c6b9 44%, #e7bf91 75%, #c49c7b 100%); }
.moment-picture::after { content: ''; position: absolute; inset: 0; background: linear-gradient(180deg, transparent 55%, #173c3b7a); }
.moment-sun { position: absolute; left: 61%; top: 26%; width: 2.5rem; height: 2.5rem; border-radius: 50%; background: #ffe3a9; box-shadow: 0 0 2rem #ffdda596; }
.moment-building { position: absolute; bottom: 0; background-color: #355a5a; background-image: repeating-linear-gradient(90deg, transparent 0 9px, #96aa8f 9px 12px, transparent 12px 18px); border-top: 4px solid #305151; }
.building-one { left: -2%; width: 30%; height: 28%; }
.building-two { left: 25%; width: 28%; height: 40%; }
.building-three { right: 0; width: 36%; height: 24%; }
.moment-picture-label { position: absolute; z-index: 1; left: .8rem; top: .65rem; color: #fff; font-size: .65rem; letter-spacing: .13em; text-shadow: 0 1px 5px #173c3b; }
.moment-caption { display: flex; align-items: center; gap: .5rem; padding: .75rem .2rem .3rem; }
.moment-avatar { display: grid; place-items: center; flex-shrink: 0; width: 1.7rem; height: 1.7rem; border-radius: 50%; color: var(--text-link); background: var(--accent-soft); font-size: .7rem; }
.moment-caption strong { display: block; font-size: .7rem; font-weight: 600; }
.moment-caption div > span { display: block; margin-top: .1rem; color: var(--text-muted); font-size: .55rem; }
.moment-caption svg { margin-left: auto; flex-shrink: 0; width: 1rem; height: 1rem; color: var(--text-link); }
.story-note { position: absolute; right: -.25rem; top: 11.5rem; display: flex; align-items: center; gap: .55rem; padding: .65rem 1rem; transform: rotate(5deg); color: var(--text-primary); background: color-mix(in srgb, var(--accent-1) 13%, var(--surface-raised)); border: 1px solid var(--accent-line); border-radius: var(--radius-md); box-shadow: var(--shadow-sm); font-size: .75rem; line-height: 1.7; }
.note-symbol { align-self: flex-start; color: var(--text-link); font-family: Georgia, serif; font-size: 2.5rem; line-height: 1; }
.note-spark { align-self: flex-end; color: var(--text-link); font-size: 1.45rem; padding-left: .75rem; }
.story-sticker { position: absolute; left: .7rem; top: 16rem; font-size: .65rem; color: var(--text-muted); letter-spacing: .08em; transform: rotate(-5deg); }
.story-footer { display: flex; align-items: center; gap: .65rem; margin-top: auto; padding-top: 1rem; color: var(--text-muted); font-size: .65rem; letter-spacing: .12em; }
.story-footer-line { width: 1.5rem; height: 1px; background: var(--accent-line); }
.story-footer-index { margin-left: auto; font-size: .6rem; font-variant-numeric: tabular-nums; }
.auth-panel { display: grid; align-items: center; min-width: 0; padding: 3rem clamp(1.5rem, 3.5vw, 3rem); }
.auth-card { width: 100%; min-width: 0; max-width: 26rem; margin: 0 auto; }
.auth-eyebrow { display: flex; align-items: center; gap: .45rem; color: var(--text-link); font-size: .7rem; font-weight: 600; letter-spacing: .08em; margin-bottom: .8rem; }
.auth-card h1 { font-size: clamp(1.65rem, 3.3vw, 2.25rem); line-height: 1.35; letter-spacing: -.035em; text-wrap: balance; }
.title-dot { color: var(--text-link); padding-left: .08em; }
.auth-intro { margin: .75rem 0 2rem; font-size: .85rem; line-height: 1.8; }
.auth-card fieldset { border: 0; min-width: 0; padding: 0; margin: 0 0 1.5rem; }
.auth-card legend { display: flex; align-items: center; gap: .45rem; font-weight: 600; font-size: .9rem; margin-bottom: 1rem; }
.fieldset-index { display: inline-grid; place-items: center; width: 1.6rem; height: 1.6rem; color: var(--text-link); background: var(--accent-soft); border-radius: var(--radius-xs); font-size: .65rem; font-weight: 600; }
.auth-card .form-group { margin-bottom: 1.25rem; }
.auth-card .form-group label { font-size: .8rem; font-weight: 600; color: var(--text-primary); margin-bottom: .5rem; transition: color var(--motion-fast) var(--ease); }
.auth-card .form-group:focus-within label { color: var(--text-link); }
.optional-label { margin-left: .3rem; font-size: .7rem; font-weight: 400; color: var(--text-muted); }
.auth-card input, .auth-card textarea { min-height: 3.15rem; padding: .8rem .9rem; font-size: max(1rem, var(--font-base)); border-color: var(--control-border); background: color-mix(in srgb, var(--bg-input) 55%, transparent); }
.auth-card input::placeholder, .auth-card textarea::placeholder { color: var(--text-muted); font-size: .85rem; }
.auth-card input:focus, .auth-card textarea:focus { border-color: var(--focus-ring); background: var(--bg-input-focus); box-shadow: 0 0 0 3px var(--accent-soft); }
.auth-card input:focus-visible, .auth-card textarea:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
.auth-card input[aria-invalid='true'] { border-color: var(--danger); background: color-mix(in srgb, var(--danger) 5%, var(--bg-input)); }
.auth-card input[aria-invalid='true']:focus { box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 14%, transparent); }
.password-control { position: relative; }
.password-control input { padding-right: 4rem; }
.password-toggle { position: absolute; inset-block-start: .2rem; inset-inline-end: .2rem; min-width: 3.35rem; min-height: 2.75rem; padding: .4rem .55rem; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text-link); font-size: .75rem; font-weight: 600; cursor: pointer; }
.password-toggle:hover { background: var(--accent-soft); }
.password-toggle:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.field-help { font-size: .7rem; line-height: 1.6; margin-top: .4rem; color: var(--text-muted); }
.login-form .field-help { min-height: 1.15rem; }
.field-error { color: var(--danger-light); }
.field-error::before { content: '!'; display: inline-grid; place-items: center; width: .8rem; height: .8rem; margin-right: .35rem; border: 1px solid currentColor; border-radius: 50%; font-size: .55rem; line-height: 1; font-weight: 700; }
.form-notice { display: grid; gap: .2rem; padding: .85rem 1rem; margin-bottom: 1.25rem; color: var(--text-primary); background: color-mix(in srgb, var(--danger) 8%, var(--surface-raised)); border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent); border-left: 3px solid var(--danger); border-radius: var(--radius-sm); font-size: .8rem; line-height: 1.7; }
.form-notice strong { color: var(--danger); font-size: .8rem; }
.form-notice .text-action { justify-self: start; margin: .25rem 0 -.35rem; padding-left: 0; }
.auth-submit { width: 100%; justify-content: space-between; min-height: 3.15rem; margin-top: .4rem; padding-inline: 1.1rem; font-size: .85rem; }
.submit-arrow { font-size: 1.2rem; font-weight: 400; transition: transform var(--motion-fast) var(--ease); }
.auth-submit:hover:not(:disabled) .submit-arrow { transform: translateX(3px); }
.auth-footer { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: .4rem; margin-top: 1.5rem; font-size: .8rem; }
.auth-footer .text-muted { font-size: inherit; }
.auth-footer a { display: inline-flex; align-items: center; gap: .2rem; min-height: 2.75rem; font-weight: 600; text-underline-offset: .25rem; }
.auth-footer a:hover { text-decoration: underline; }
.auth-panel-footer { display: flex; align-items: center; justify-content: center; gap: .4rem; margin-top: 2.3rem; padding-top: 1.25rem; border-top: 1px solid var(--border); color: var(--text-muted); font-size: .65rem; letter-spacing: .06em; }
.auth-panel-footer svg { width: .95rem; height: .95rem; flex-shrink: 0; }
.auth-transition { text-align: center; }
.auth-transition .auth-eyebrow { justify-content: center; }
.auth-transition h1 { font-size: 1.4rem; margin-bottom: 2rem; }
.auth-transition-note { margin-top: 1.5rem; font-size: .75rem; color: var(--text-muted); }
.test-entry { margin-top: 1.75rem; padding-top: 1.25rem; border-top: 1px solid var(--border); }
.test-entry h2 { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem; font-size: .95rem; margin-bottom: .6rem; }
.test-entry h2 > span { padding: .15rem .45rem; color: var(--text-link); background: var(--accent-soft); border-radius: var(--radius-xs); font-size: .6rem; font-weight: 500; }
.test-entry p { font-size: .75rem; line-height: 1.8; margin-bottom: .65rem; }
.auth-footnote { text-align: center; font-size: .7rem; line-height: 1.7; margin-top: 1rem; }
.text-action { color: var(--text-link); background: none; border: 0; min-height: 2.75rem; padding: .4rem; text-decoration: underline; text-underline-offset: .2rem; cursor: pointer; font-size: .8rem; }
.auth-shell-setup .auth-story { justify-content: flex-start; }
@media (min-width: 741px) {
  .auth-shell-setup .auth-story-copy { margin-top: 4rem; }
  .auth-shell-setup .story-board { margin-top: 3rem; }
}
@media (max-width: 900px) and (min-width: 741px) {
  .auth-story { padding-inline: 1.5rem; }
  .auth-panel { padding-inline: 1.5rem; }
  .story-title { font-size: 1.85rem; }
  .story-note { right: 0; padding-inline: .7rem; }
  .note-spark { padding-left: .2rem; }
}
@media (max-width: 740px) {
  .auth-page { min-height: auto; padding-top: 0; }
  .auth-page::before { inset: -1rem 0; }
  .auth-shell { grid-template-columns: minmax(0, 1fr); min-height: 0; max-width: 33rem; margin-inline: auto; }
  .auth-story { padding: 1.5rem 1.5rem 1.25rem; border-right: 0; border-bottom: 1px solid var(--border); }
  .auth-brand { gap: .55rem; font-size: 1rem; }
  .auth-brand-mark { flex-basis: 2.3rem; height: 2.3rem; }
  .auth-brand-mark svg { width: 1.6rem; height: 1.6rem; }
  .auth-brand small { font-size: .5rem; }
  .auth-story-copy { margin-top: 1.4rem; }
  .story-kicker { font-size: .65rem; }
  .story-title { margin-top: .5rem; font-size: clamp(1.45rem, 6vw, 1.9rem); line-height: 1.5; }
  .story-title br { display: none; }
  .story-description { margin-top: .5rem; font-size: .75rem; }
  .story-description br { display: none; }
  .story-board, .story-footer { display: none; }
  .auth-panel { padding: 2rem 1.5rem 1.5rem; }
  .auth-intro { margin-bottom: 1.5rem; }
  .auth-panel-footer { margin-top: 1.5rem; }
  .auth-transition { padding-block: 1rem; }
}
@media (max-width: 380px) {
  .auth-story, .auth-panel { padding-inline: 1.1rem; }
  .auth-card h1 { font-size: 1.65rem; }
  .story-title { font-size: 1.35rem; }
}
@media (forced-colors: active) {
  .auth-shell, .auth-brand-mark, .story-note { border: 1px solid CanvasText; }
  .auth-story { background: Canvas; }
  .auth-page::before, .auth-story::before, .story-board { display: none; }
  .auth-card input[aria-invalid='true'] { outline: 2px dashed CanvasText; outline-offset: 2px; }
  .title-dot, .auth-story em { color: CanvasText; }
}
</style>
