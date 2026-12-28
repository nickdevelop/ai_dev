<script setup lang="ts">
// ConnectionErrorView (Type 05 · 独立聚焦页): fallback screen shown when the
// initial session check fails (e.g. remote server is unreachable, 502/503).
// Provides a direct retry action and, in the desktop shell, one-click
// switching back to local or another saved connection without requiring auth.
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { describeApiError } from '../api/client'
import { useDesktopConnection } from '../shared/desktop'
import { useAuthStore } from '../stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const desktop = useDesktopConnection()

const retrying = ref(false)
const switchingId = ref<string | null>(null)
const actionError = ref('')

const errorText = computed(
  () => actionError.value || auth.sessionError || '无法连接到后端服务，请检查网络或服务状态。',
)

const currentConnLabel = computed(() => {
  const conn = desktop.selfConnection.value
  if (!conn) return ''
  return conn.url ? `${conn.name}（${conn.url}）` : conn.name
})

const otherConnections = computed(() => {
  const currentId = desktop.selfConnection.value?.id
  return desktop.connections.value.filter((c) => c.id !== currentId && c.id !== 'local')
})

const canSwitchToLocal = computed(() => desktop.isDesktop.value && !desktop.isLocal.value)

onMounted(() => {
  if (desktop.isDesktop.value) {
    void desktop.refresh()
  }
})

async function retry() {
  if (retrying.value || switchingId.value) return
  retrying.value = true
  actionError.value = ''
  try {
    await auth.fetchSession()
    const redirect = typeof route.query.redirect === 'string' ? route.query.redirect : ''
    if (!auth.isAuthenticated) {
      await router.replace({ name: 'login' })
    } else if (redirect && redirect.startsWith('/')) {
      await router.replace(redirect)
    } else {
      await router.replace({ name: 'home' })
    }
  } catch (error) {
    const msg = describeApiError(error, '无法连接到后端服务，请检查网络或服务状态。')
    auth.setSessionError(msg)
    actionError.value = msg
  } finally {
    retrying.value = false
  }
}

async function switchConnection(id: string) {
  if (switchingId.value || retrying.value) return
  switchingId.value = id
  actionError.value = ''
  try {
    await desktop.switchTarget(id)
  } catch (error) {
    actionError.value = error instanceof Error ? error.message : '切换连接失败，请重试。'
  } finally {
    switchingId.value = null
  }
}
</script>

<template>
  <div class="focused-stage">
    <main class="focused-card conn-error">
      <header class="focused-card-head">
        <span class="conn-error-glyph" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
        </span>
        <h1 class="conn-error-title">无法连接到服务</h1>
        <p class="conn-error-subtitle">
          {{ currentConnLabel ? `当前连接：${currentConnLabel}` : '后端服务暂时不可用' }}
        </p>
      </header>

      <div class="focused-card-body conn-error-body">
        <p class="conn-error-message" role="alert">{{ errorText }}</p>

        <div class="conn-error-actions">
          <el-button
            type="primary"
            size="large"
            class="conn-error-btn"
            :loading="retrying"
            :disabled="retrying || switchingId !== null"
            @click="retry"
          >
            重试连接
          </el-button>

          <el-button
            v-if="canSwitchToLocal"
            size="large"
            class="conn-error-btn"
            :loading="switchingId === 'local'"
            :disabled="retrying || switchingId !== null"
            @click="switchConnection('local')"
          >
            切换到本地服务
          </el-button>
        </div>

        <div v-if="desktop.isDesktop.value && otherConnections.length > 0" class="conn-error-others">
          <div class="conn-error-others-title">或切换到其他连接</div>
          <div class="conn-error-others-list">
            <button
              v-for="conn in otherConnections"
              :key="conn.id"
              type="button"
              class="conn-error-item"
              :disabled="retrying || switchingId !== null"
              @click="switchConnection(conn.id)"
            >
              <span class="conn-error-item-name">{{ conn.name }}</span>
              <span v-if="conn.url" class="conn-error-item-url">{{ conn.url }}</span>
            </button>
          </div>
        </div>
      </div>

      <footer class="conn-error-foot">
        <span>服务状态</span>
        <span class="conn-error-status">
          <span class="conn-error-dot" aria-hidden="true"></span>
          连接不可用
        </span>
      </footer>
    </main>
  </div>
</template>

<style scoped>
.conn-error-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  margin-bottom: 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-danger);
}

.conn-error-title {
  margin: 0;
  font-size: var(--text-size-14);
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--color-text);
}

.conn-error-subtitle {
  margin: 4px 0 0;
  font-size: var(--text-size-12);
  line-height: 1.5;
  color: var(--color-text-muted);
  word-break: break-all;
}

.conn-error-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  text-align: left;
}

.conn-error-message {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-12);
  line-height: 1.5;
  color: var(--color-text);
  word-break: break-word;
}

.conn-error-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.conn-error-btn {
  width: 100%;
  margin-left: 0;
}

.conn-error-others {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--color-border);
}

.conn-error-others-title {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.conn-error-others-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.conn-error-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  color: var(--color-text);
  text-align: left;
  cursor: pointer;
}

.conn-error-item:hover:not(:disabled) {
  background: var(--color-surface-muted);
}

.conn-error-item:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.conn-error-item-name {
  font-size: var(--text-size-12);
  font-weight: 500;
}

.conn-error-item-url {
  font-size: var(--text-size-11);
  font-family: var(--font-mono);
  color: var(--color-text-muted);
  word-break: break-all;
}

.conn-error-foot {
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

.conn-error-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--color-text);
}

.conn-error-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--color-danger);
}
</style>
