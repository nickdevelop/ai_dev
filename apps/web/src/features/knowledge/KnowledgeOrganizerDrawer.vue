<script setup lang="ts">
import { computed, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Document, MagicStick, Plus } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { describeApiError } from '../../api/client'
import type { ExecutionMode } from '../../api/sessions'
import { useAgentsStore } from '../../stores/agents'
import { useKnowledgeStore } from '../../stores/knowledge'
import { useSessionsStore } from '../../stores/sessions'
import SessionChatPanel from '../chat/SessionChatPanel.vue'
import ChatComposerFrame from '../chat/composer/ChatComposerFrame.vue'
import ModelSelect from '../../shared/components/ModelSelect.vue'
import { useComposerKeyboard } from '../chat/composer/useComposerKeyboard'

const router = useRouter()
const store = useKnowledgeStore()
const sessionsStore = useSessionsStore()
const agentsStore = useAgentsStore()

const activeSessionId = ref<string | null>(null)
const isActive = ref(true)
const creatingNew = ref(false)
const draftText = ref('')
const selectedModel = ref('')
const selectedExecutionMode = ref<ExecutionMode>('build')
const sending = ref(false)

const quickPrompts = [
  {
    label: '整理收集箱',
    text: '请扫描 inbox/ 收集箱里的全部待整理文档，结合 AGENTS.md 中的知识库清单给出归档方案。',
  },
  {
    label: '巡检目录规范',
    text: '检查当前知识库目录结构，指出命名不规范或可以合并的重复文档。',
  },
  {
    label: '按主题归档',
    text: '请读取 inbox/ 中的文档摘要并帮我归档到对应的知识库目录。',
  },
]

const organizerProjectId = computed(() => store.workspace?.organizerProjectId ?? 0)
const organizerBackend = computed(() => store.workspace?.organizerBackend ?? '')

const backendCaps = computed(() =>
  organizerBackend.value ? agentsStore.capabilitiesFor(organizerBackend.value) : null,
)
const backendLabel = computed(() =>
  organizerBackend.value ? agentsStore.backendLabel(organizerBackend.value) : '内置 Agent',
)

const organizerSessions = computed(() => {
  const pid = organizerProjectId.value
  if (!pid) return []
  return sessionsStore.sessionsByProject[pid] ?? []
})

const sessionOptions = computed(() =>
  organizerSessions.value.map((s) => ({
    id: s.id,
    label: s.title?.trim() || `整理会话 ${s.id.slice(0, 8)}`,
  })),
)

const {
  sendShortcut,
  sendMenuOpen,
  sendShortcutHint,
  setShortcut,
  onWindowClick,
} = useComposerKeyboard(() => void submitNewSession())

const composerPlaceholder = computed(
  () => `输入整理指令，例如：帮我把收集箱里的报告归档到对应知识库...（${sendShortcutHint.value}）`,
)

onMounted(async () => {
  window.addEventListener('click', onWindowClick)
  await agentsStore.loadBackends()
  if (organizerProjectId.value) {
    await loadOrganizerSessions()
  }
})

onUnmounted(() => {
  window.removeEventListener('click', onWindowClick)
})

onActivated(() => {
  isActive.value = true
})

onDeactivated(() => {
  isActive.value = false
})

async function loadOrganizerSessions() {
  const pid = organizerProjectId.value
  if (!pid) return
  await sessionsStore.loadSessions(pid)
  const list = sessionsStore.sessionsByProject[pid] ?? []
  if (!creatingNew.value && !activeSessionId.value && list.length > 0) {
    activeSessionId.value = list[0].id
  }
}

watch(organizerProjectId, (pid) => {
  if (pid > 0) {
    void loadOrganizerSessions()
  }
})

// Consume preset prompts triggered from document suggestion acceptance.
watch(
  () => store.pendingOrganizerDraft,
  (pending) => {
    if (!pending) return
    const text = store.consumePendingOrganizerDraft()
    if (!text) return
    creatingNew.value = true
    activeSessionId.value = null
    draftText.value = text
    void nextTick(() => {
      const el = document.getElementById('kb-organizer-input') as HTMLTextAreaElement | null
      el?.focus()
    })
  },
  { immediate: true },
)

// Auto-refresh knowledge bases & active tree when a turn finishes or emits file changes.
watch(
  () => (activeSessionId.value ? sessionsStore.sessionTurns[activeSessionId.value] : undefined),
  (nextTurn, prevTurn) => {
    if (prevTurn === 'running' && nextTurn === 'idle') {
      void store.refreshSilent()
    }
  },
)

watch(
  () => (activeSessionId.value ? sessionsStore.latestChangesFor(activeSessionId.value) : null),
  (changes, prev) => {
    if (changes && changes !== prev && changes.files?.length > 0) {
      void store.refreshSilent()
    }
  },
)

function startNewSession() {
  creatingNew.value = true
  activeSessionId.value = null
  draftText.value = ''
}

function onSelectSession(id: string | null) {
  creatingNew.value = false
  activeSessionId.value = id
}

function onSessionDeleted(deletedId: string) {
  const pid = organizerProjectId.value
  if (pid) {
    void sessionsStore.loadSessions(pid).then(() => {
      const list = sessionsStore.sessionsByProject[pid] ?? []
      if (activeSessionId.value === deletedId) {
        activeSessionId.value = list[0]?.id ?? null
        creatingNew.value = activeSessionId.value === null
      }
    })
  } else {
    activeSessionId.value = null
    creatingNew.value = true
  }
}

async function onOpenFileFromAgent(rawPath: string) {
  let clean = rawPath.replace(/\\/g, '/')
  const root = (store.workspace?.rootPath ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (root && clean.startsWith(`${root}/`)) {
    clean = clean.slice(root.length + 1)
  }
  clean = clean.replace(/^\/+/, '')
  const slashIdx = clean.indexOf('/')
  if (slashIdx <= 0) return
  const kbSlug = clean.slice(0, slashIdx)
  const relPath = clean.slice(slashIdx + 1)
  if (!relPath.toLowerCase().endsWith('.md')) return
  if (!store.bases.some((b) => b.slug === kbSlug)) return

  try {
    if (kbSlug !== store.activeKbSlug) {
      await store.selectBase(kbSlug)
    }
    await store.openDoc(kbSlug, relPath)
    void router.push({ name: 'knowledge-base', params: { kbSlug } })
  } catch {
    // Ignore unresolved file link
  }
}

async function submitNewSession(overrideText?: string) {
  const text = (overrideText ?? draftText.value).trim()
  if (!text || sending.value) return
  if (!organizerProjectId.value || !organizerBackend.value) {
    ElMessage.warning('知识库工作区尚未就绪')
    return
  }

  sending.value = true
  try {
    const created = await sessionsStore.createSession(organizerProjectId.value, {
      backend: organizerBackend.value,
      message: text,
      model: selectedModel.value || undefined,
      executionMode: backendCaps.value?.planMode ? selectedExecutionMode.value : undefined,
    })
    if (!created) {
      ElMessage.error(sessionsStore.error || '创建整理会话失败')
      return
    }
    if (overrideText === undefined) {
      draftText.value = ''
    }
    creatingNew.value = false
    await sessionsStore.refreshSessions(organizerProjectId.value)
    activeSessionId.value = created.id
  } catch (err) {
    ElMessage.error(describeApiError(err, '发送整理指令失败'))
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <!-- Global .kb-organizer-drawer overrides live in apps/web/src/theme/element-tokens.css -->
  <el-drawer
    :model-value="isActive && store.aiDrawerOpen"
    size="520px"
    direction="rtl"
    :with-header="false"
    append-to-body
    class="kb-organizer-drawer"
    data-test="knowledge-ai-drawer"
    @update:model-value="store.setAiDrawerOpen(Boolean($event))"
  >
    <div class="ai-drawer">
      <header class="ai-drawer-head">
        <div class="ai-drawer-title-group">
          <el-icon class="ai-drawer-icon"><MagicStick /></el-icon>
          <span class="ai-drawer-title">AI 知识整理助手</span>
          <el-tag type="info" :title="`固定使用 ${backendLabel}`">{{ backendLabel }}</el-tag>
        </div>
        <div class="ai-drawer-controls">
          <el-select
            v-if="sessionOptions.length > 0"
            :model-value="activeSessionId ?? undefined"
            size="small"
            class="ai-session-select"
            placeholder="切换整理会话"
            data-test="ai-session-select"
            @update:model-value="onSelectSession($event ?? null)"
          >
            <el-option
              v-for="opt in sessionOptions"
              :key="opt.id"
              :label="opt.label"
              :value="opt.id"
            />
          </el-select>
          <el-button
            size="small"
            :icon="Plus"
            title="新建整理会话"
            data-test="ai-new-session-btn"
            @click="startNewSession"
          >
            新会话
          </el-button>
          <el-button
            link
            size="small"
            data-test="ai-close-drawer-btn"
            @click="store.setAiDrawerOpen(false)"
          >
            关闭
          </el-button>
        </div>
      </header>

      <div class="ai-scope-bar">
        <span class="ai-scope-path" :title="store.workspace?.rootPath || '<dataDir>/knowledge/'">
          工作区：{{ store.workspace?.rootPath || '<dataDir>/knowledge/' }}
        </span>
        <el-tag type="success">AGENTS.md</el-tag>
      </div>

      <!-- Active Standard Builtin Agent Session -->
      <div v-if="activeSessionId && organizerProjectId" class="ai-session-host">
        <SessionChatPanel
          :key="activeSessionId"
          :project-id="organizerProjectId"
          :session-id="activeSessionId"
          :hide-side-rail="true"
          :stay-on-delete="true"
          @deleted="onSessionDeleted"
          @open-file="onOpenFileFromAgent"
        />
      </div>

      <!-- New / Empty Organizer Session -->
      <div v-else class="ai-new-session-host">
        <div class="ai-welcome-scroll">
          <div class="ai-welcome-card">
            <div class="ai-welcome-head">
              <el-icon><Document /></el-icon>
              <span>知识库整理助手已就绪</span>
            </div>
            <p class="ai-welcome-desc">
              已挂载内置知识库工作区与最新 <code>AGENTS.md</code> 清单。你可以点击下方快捷指令，或直接输入整理要求。
            </p>
          </div>
        </div>

        <div class="ai-composer-area">
          <div class="quick-prompts">
            <el-button
              v-for="qp in quickPrompts"
              :key="qp.label"
              size="small"
              :disabled="sending"
              @click="void submitNewSession(qp.text)"
            >
              {{ qp.label }}
            </el-button>
          </div>

          <ChatComposerFrame
            v-model="draftText"
            input-id="kb-organizer-input"
            label="输入整理指令"
            :placeholder="composerPlaceholder"
            :min-lines="3"
            :max-lines="8"
            :running="sending"
            :can-send="Boolean(draftText.trim()) && !sending"
            :send-shortcut="sendShortcut"
            :send-menu-open="sendMenuOpen"
            @update:send-menu-open="sendMenuOpen = $event"
            @set-shortcut="setShortcut"
            @submit="void submitNewSession()"
          >
            <template #bar-left>
              <ModelSelect
                v-if="organizerBackend"
                v-model="selectedModel"
                :backend="organizerBackend"
                :model-selection="backendCaps?.modelSelection ?? true"
              />
            </template>
          </ChatComposerFrame>
        </div>
      </div>
    </div>
  </el-drawer>
</template>

<style scoped>
.ai-drawer {
  width: 100%;
  height: 100%;
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
}

.ai-drawer-head {
  height: 48px;
  padding: 0 12px;
  border-bottom: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-shrink: 0;
}

.ai-drawer-title-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ai-drawer-icon {
  color: var(--color-accent);
  flex-shrink: 0;
}

.ai-drawer-title {
  font-size: var(--text-size-13);
  font-weight: 600;
  color: var(--color-text);
  white-space: nowrap;
}

.ai-drawer-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.ai-session-select {
  width: 140px;
}

.ai-scope-bar {
  padding: 6px 12px;
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.ai-scope-path {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ai-session-host {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 8px 10px 10px;
}

.ai-new-session-host {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ai-welcome-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 12px;
}

.ai-welcome-card {
  padding: 12px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
}

.ai-welcome-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--text-size-12);
  font-weight: 600;
  color: var(--color-text);
  margin-bottom: 6px;
}

.ai-welcome-desc {
  margin: 0;
  font-size: var(--text-size-12);
  line-height: 1.6;
  color: var(--color-text-muted);
}

.ai-welcome-desc code {
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  color: var(--color-text);
}

.ai-composer-area {
  border-top: 1px solid var(--color-border);
  padding: 8px 12px 10px;
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.quick-prompts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
</style>
