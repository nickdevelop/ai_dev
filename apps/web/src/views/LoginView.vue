<script setup lang="ts">
// LoginView (Type 05 · 独立聚焦页): the platform's password gate.
//
// This is one of only two screens allowed to centre a single card outside the
// workbench shell (§2.6): `.focused-stage` is the L0 canvas, `.focused-card` the
// L1 sheet with an L2 `.focused-card-head`. It is also the only form on the
// platform permitted to use `size="large"` (32px) controls with a full-width
// primary button. Everything else — 3px radius, 1px rules, zero resting shadow,
// token-only colour — is the same skin every other page wears.
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { describeApiError } from '../api/client'
import { useAuthStore } from '../stores/auth'

const router = useRouter()
const auth = useAuthStore()

const password = ref('')
const confirmPassword = ref('')
const errorMessage = ref('')
const submitting = ref(false)

async function submit() {
  if (submitting.value || password.value === '') return
  if (auth.needsSetup) {
    if (confirmPassword.value === '') return
    if (password.value !== confirmPassword.value) {
      errorMessage.value = '两次输入的密码不一致，请重新输入。'
      return
    }
  }

  submitting.value = true
  errorMessage.value = ''
  try {
    if (auth.needsSetup) {
      await auth.setupPassword(password.value)
    } else {
      await auth.login(password.value)
    }
    password.value = ''
    confirmPassword.value = ''
    await router.push({ name: 'home' })
  } catch (error) {
    errorMessage.value = describeApiError(
      error,
      auth.needsSetup ? '设置密码失败，请重试。' : '登录失败，请重试。',
    )
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="focused-stage">
    <main class="focused-card login">
      <header class="focused-card-head">
        <span class="login-glyph" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="4 17 10 11 4 5" />
            <line x1="12" y1="19" x2="20" y2="19" />
          </svg>
        </span>
        <h1 class="login-title">AI 开发项目管理平台</h1>
        <p class="login-subtitle">
          {{ auth.needsSetup ? '检测到首次在本机启动，请设置初始访问密码' : '工程工作台与智能体协同环境' }}
        </p>
      </header>

      <div class="focused-card-body">
        <el-form class="login-form" label-position="top" size="large" @submit.prevent="submit">
          <el-form-item :label="auth.needsSetup ? '设置平台密码' : '平台密码'">
            <el-input
              id="login-password"
              v-model="password"
              type="password"
              show-password
              :autocomplete="auth.needsSetup ? 'new-password' : 'current-password'"
              :disabled="submitting"
              :placeholder="auth.needsSetup ? '请输入新的平台密码' : '请输入平台密码'"
            />
          </el-form-item>

          <el-form-item v-if="auth.needsSetup" label="确认密码">
            <el-input
              id="login-confirm-password"
              v-model="confirmPassword"
              type="password"
              show-password
              autocomplete="new-password"
              :disabled="submitting"
              placeholder="请再次输入平台密码"
            />
          </el-form-item>

          <el-button
            type="primary"
            size="large"
            class="login-submit"
            native-type="submit"
            :loading="submitting"
            :disabled="submitting || password === '' || (auth.needsSetup && confirmPassword === '')"
          >
            {{ auth.needsSetup ? '设置密码并登录' : '登录' }}
          </el-button>

          <p v-if="errorMessage" class="login-error form-error-msg" role="alert">{{ errorMessage }}</p>
        </el-form>
      </div>

      <footer class="login-foot">
        <span>服务状态</span>
        <span class="login-status">
          <span class="status-dot-sm" aria-hidden="true"></span>
          本地服务就绪
        </span>
      </footer>
    </main>
  </div>
</template>

<style scoped>
/* 34px hairline glyph block on the L2 head — the same terminal identity every
   other page carries, at the Type 05 scale. */
.login-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  margin-bottom: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-accent);
}

.login-title {
  margin: 0;
  font-size: var(--text-size-14);
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--color-text);
}

.login-subtitle {
  margin: 4px 0 0;
  font-size: var(--text-size-12);
  line-height: 1.5;
  color: var(--color-text-muted);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  text-align: left;
}

/* The one place a full-width large primary button is allowed (§2.6). */
.login-submit {
  width: 100%;
}

.login-error {
  margin: 0;
  text-align: left;
  font-size: var(--text-size-11);
  line-height: 1.4;
  color: var(--color-danger);
}

/* L2 footer band: the service readout, on the same muted inset as every other
   card footer in the platform. */
.login-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 16px;
  border-top: 1px solid var(--color-border);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  font-family: var(--font-mono);
  color: var(--color-text-muted);
}

.login-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text);
}
</style>
