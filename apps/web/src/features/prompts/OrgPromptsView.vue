<script setup lang="ts">
// OrgPromptsView: Master-Detail reading & governance workbench for AI prompts.
// Left pane: segmented type filter (all/role/flow), search input, and compact list
// with 2px accent selection indicator. Right pane: full prompt detail with
// Source / Preview toggle, copy, edit dialog and delete actions.
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CopyDocument, Delete, Edit, EditPen, Plus, Search } from '@element-plus/icons-vue'
import { formatListTime } from '../../shared/format'
import { usePromptsStore } from '../../stores/prompts'
import type { Prompt, PromptType } from '../../api/prompts'
import { describeApiError } from '../../api/client'
import { PromptManageDialog } from './index'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'
import MarkdownPreview from '../../shared/components/MarkdownPreview.vue'
import CodeView from '../files/CodeView.vue'

type PromptFilter = 'all' | 'role' | 'flow'

const props = withDefaults(
  defineProps<{
    hideHeader?: boolean
  }>(),
  {
    hideHeader: false,
  },
)

const route = useRoute()
const router = useRouter()
const promptsStore = usePromptsStore()

const keyword = ref('')
const filter = ref<PromptFilter>('all')
const selectedId = ref<number | null>(null)
const previewMode = ref<'preview' | 'source'>('source')
const showEditDialog = ref(false)
const editingPrompt = ref<Prompt | null>(null)
const codeViewRef = ref<InstanceType<typeof CodeView> | null>(null)
const draftContent = ref('')
const savingInline = ref(false)

onMounted(async () => {
  if (promptsStore.prompts.length === 0) {
    await promptsStore.loadPrompts()
  }
  syncRouteState()
  ensureSelection()
})

watch(
  () => [route.query, promptsStore.prompts],
  () => {
    syncRouteState()
    ensureSelection()
  },
  { deep: true },
)

const roleCount = computed(() => (promptsStore.prompts || []).filter((p) => p.type === 'role').length)
const flowCount = computed(() => (promptsStore.prompts || []).filter((p) => p.type === 'flow').length)

const filteredPrompts = computed(() => {
  let list = promptsStore.prompts || []
  if (filter.value !== 'all') {
    list = list.filter((p) => p.type === filter.value)
  }
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return list
  return list.filter(
    (p) =>
      p.name.toLowerCase().includes(kw) ||
      (p.description && p.description.toLowerCase().includes(kw)) ||
      p.content.toLowerCase().includes(kw),
  )
})

watch(filteredPrompts, () => {
  ensureSelection()
})

function ensureSelection() {
  const list = filteredPrompts.value
  if (list.length === 0) {
    selectedId.value = null
    return
  }
  if (!selectedId.value || !list.some((p) => p.id === selectedId.value)) {
    selectedId.value = list[0].id
  }
}

const activePrompt = computed<Prompt | null>(() => {
  if (!selectedId.value) return null
  return filteredPrompts.value.find((p) => p.id === selectedId.value) ?? null
})

const isDirty = computed(() => {
  if (!activePrompt.value) return false
  return draftContent.value !== (activePrompt.value.content ?? '')
})

watch(
  () => [activePrompt.value?.id, activePrompt.value?.content],
  ([nextId, nextContent], prev) => {
    const prevId = prev?.[0]
    if (nextId !== prevId || !isDirty.value) {
      draftContent.value = typeof nextContent === 'string' ? nextContent : ''
    }
  },
  { immediate: true },
)

async function confirmDiscardIfDirty(): Promise<boolean> {
  if (!isDirty.value) return true
  try {
    await ElMessageBox.confirm(
      `提示词「${activePrompt.value?.name ?? ''}」有未保存的源码修改，继续操作将丢失这些更改，确定继续吗？`,
      '放弃未保存修改',
      {
        confirmButtonText: '放弃并继续',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
    return true
  } catch {
    return false
  }
}

async function selectPrompt(id: number) {
  if (id === selectedId.value) return
  if (!(await confirmDiscardIfDirty())) return
  selectedId.value = id
}

async function saveInlineContent(contentOverride?: string) {
  const prompt = activePrompt.value
  if (!prompt || savingInline.value) return
  const nextContent =
    contentOverride !== undefined
      ? contentOverride
      : previewMode.value === 'source' && codeViewRef.value
        ? codeViewRef.value.getDraftContent()
        : draftContent.value
  if (nextContent === (prompt.content ?? '')) return

  savingInline.value = true
  try {
    const saved = await promptsStore.updatePrompt(prompt.id, {
      name: prompt.name,
      type: prompt.type,
      description: prompt.description,
      content: nextContent,
    })
    if (saved) {
      draftContent.value = saved.content ?? ''
      ElMessage.success(`已保存「${saved.name}」`)
    }
  } catch (err) {
    ElMessage.error(describeApiError(err, '保存提示词失败'))
  } finally {
    savingInline.value = false
  }
}

function syncRouteState() {
  if (route.query.action === 'new') {
    editingPrompt.value = null
    showEditDialog.value = true
  } else if (route.query.edit) {
    const target = (promptsStore.prompts || []).find((x) => x.id === Number(route.query.edit))
    if (target) {
      editingPrompt.value = target
      selectedId.value = target.id
      showEditDialog.value = true
    }
  } else if (showEditDialog.value) {
    showEditDialog.value = false
    editingPrompt.value = null
  }
}

function resetSearch() {
  keyword.value = ''
  filter.value = 'all'
}

function newType(): PromptType {
  return filter.value === 'flow' ? 'flow' : 'role'
}

function openCreateDialog() {
  editingPrompt.value = null
  showEditDialog.value = true
  void router.replace({ query: { action: 'new' } })
}

function openEditDialog(prompt: Prompt) {
  editingPrompt.value = prompt
  selectedId.value = prompt.id
  showEditDialog.value = true
  void router.replace({ query: { edit: String(prompt.id) } })
}

function onCloseDialog() {
  showEditDialog.value = false
  editingPrompt.value = null
  void router.replace({ query: {} })
}

async function copyPromptBody(prompt: Prompt) {
  try {
    await navigator.clipboard.writeText(prompt.content || '')
    ElMessage.success(`已复制「${prompt.name}」正文`)
  } catch {
    ElMessage.warning('浏览器不支持自动复制，请手动选择复制')
  }
}

async function removePrompt(prompt: Prompt) {
  try {
    await ElMessageBox.confirm(
      `删除后，引用「${prompt.name}」的角色、助手与协同团队将无法继续读取其内容。`,
      `删除 AI 提示词「${prompt.name}」？`,
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消', confirmButtonType: 'danger' },
    )
  } catch {
    return
  }
  try {
    await promptsStore.deletePrompt(prompt.id)
    ElMessage.success(`已删除 AI 提示词「${prompt.name}」`)
    ensureSelection()
  } catch (err: any) {
    ElMessage.error(promptsStore.error || err?.message || '删除 AI 提示词失败')
  }
}

const emptyState = computed<'loading' | 'filtered' | 'empty'>(() => {
  if (promptsStore.loading) return 'loading'
  return keyword.value.trim() ? 'filtered' : 'empty'
})
</script>

<template>
  <div
    class="org-prompts-view"
    data-test="org-prompts-view"
    aria-label="AI 提示词"
  >
    <header v-if="!props.hideHeader" class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">AI 提示词</h1>
        </div>
        <p class="page-subtitle">
          管理角色类人设与流程类协同提示词，供助手、数字员工与协同团队统一引用。
        </p>
      </div>
    </header>

    <div class="page-list-body" data-test="prompt-panel">
      <section class="prompt-workbench surface-card surface-card--flush">
        <!-- Left Master Pane -->
        <aside class="prompt-master">
          <div class="prompt-master-head">
            <div class="prompt-master-actions">
              <el-button
                type="primary"
                size="small"
                :icon="Plus"
                class="flex-1"
                data-test="btn-create-prompt"
                @click="openCreateDialog"
              >
                新建 AI 提示词
              </el-button>
            </div>

            <div class="prompt-type-tabs" role="tablist" aria-label="按提示词类型筛选">
              <button
                type="button"
                class="type-tab"
                :class="{ 'is-active': filter === 'all' }"
                @click="filter = 'all'"
              >
                全部 ({{ promptsStore.prompts.length }})
              </button>
              <button
                type="button"
                class="type-tab"
                :class="{ 'is-active': filter === 'role' }"
                @click="filter = 'role'"
              >
                角色提示词 ({{ roleCount }})
              </button>
              <button
                type="button"
                class="type-tab"
                :class="{ 'is-active': filter === 'flow' }"
                @click="filter = 'flow'"
              >
                流程提示词 ({{ flowCount }})
              </button>
            </div>

            <el-input
              v-model="keyword"
              size="small"
              clearable
              :prefix-icon="Search"
              placeholder="搜索名称、描述或正文…"
              data-test="input-prompt-keyword"
            />
          </div>

          <div class="prompt-master-list" data-test="prompt-table">
            <div v-if="filteredPrompts.length === 0" class="prompt-list-empty">
              <ListEmptyState
                :state="emptyState"
                :icon="EditPen"
                :title="emptyState === 'filtered' ? '没有匹配的提示词' : '尚未创建提示词'"
                :hint="emptyState === 'filtered' ? `关键词「${keyword}」未命中任何提示词。` : '点击上方按钮创建角色或流程提示词。'"
                @reset="resetSearch"
              />
            </div>

            <button
              v-for="item in filteredPrompts"
              :key="item.id"
              type="button"
              class="prompt-item"
              :class="{ 'is-active': activePrompt?.id === item.id }"
              :data-test="`prompt-item-${item.id}`"
              @click="selectPrompt(item.id)"
            >
              <div class="prompt-item-top">
                <span class="prompt-item-name" :data-test="`prompt-name-${item.id}`">
                  {{ item.name }}
                </span>
                <el-tag
                  :class="['entity-chip', 'entity-chip--' + item.type]"
                  effect="light"
                  disable-transitions
                >
                  {{ item.type === 'role' ? '角色' : '流程' }}
                </el-tag>
              </div>
              <div class="prompt-item-sub">
                <span class="prompt-item-desc">{{ item.description || '暂无描述' }}</span>
                <span class="prompt-item-time font-mono">
                  {{ formatListTime(item.updatedAt || item.createdAt) }}
                </span>
              </div>
            </button>
          </div>
        </aside>

        <!-- Right Detail Pane -->
        <div class="prompt-detail">
          <template v-if="activePrompt">
            <header class="prompt-detail-head">
              <div class="prompt-detail-meta">
                <div class="prompt-detail-title-row">
                  <h2 class="prompt-detail-title">{{ activePrompt.name }}</h2>
                  <span v-if="isDirty" class="prompt-dirty-dot" title="有未保存修改" />
                  <el-tag
                    :class="['entity-chip', 'entity-chip--' + activePrompt.type]"
                    effect="light"
                    disable-transitions
                  >
                    {{ activePrompt.type === 'role' ? '角色类' : '流程类' }}
                  </el-tag>
                </div>
                <p class="prompt-detail-desc">
                  {{ activePrompt.description || '暂无描述' }}
                  <span class="prompt-detail-sep">·</span>
                  更新于
                  <span class="font-mono">{{ formatListTime(activePrompt.updatedAt || activePrompt.createdAt) }}</span>
                </p>
              </div>

              <div class="prompt-detail-actions">
                <el-segmented
                  v-model="previewMode"
                  size="small"
                  :options="[
                    { label: '源码', value: 'source' },
                    { label: '预览', value: 'preview' },
                  ]"
                />
                <el-button
                  size="small"
                  type="primary"
                  :disabled="!isDirty"
                  :loading="savingInline"
                  data-test="prompt-inline-save-btn"
                  @click="saveInlineContent()"
                >
                  保存
                </el-button>
                <el-button size="small" :icon="CopyDocument" @click="copyPromptBody(activePrompt)">
                  复制
                </el-button>
                <el-button size="small" :icon="Edit" @click="openEditDialog(activePrompt)">
                  属性
                </el-button>
                <el-button size="small" :icon="Delete" @click="removePrompt(activePrompt)">
                  删除
                </el-button>
              </div>
            </header>

            <div class="prompt-detail-body" :class="{ 'is-source': previewMode === 'source' }">
              <CodeView
                v-if="previewMode === 'source'"
                ref="codeViewRef"
                :key="activePrompt.id"
                :content="draftContent"
                :file-path="`${activePrompt.name || 'prompt'}.md`"
                :editable="true"
                :saving="savingInline"
                :hide-floating-badges="true"
                @content-change="draftContent = $event"
                @save="saveInlineContent($event)"
              />
              <div v-else class="prompt-preview">
                <MarkdownPreview :content="draftContent || '（正文为空）'" />
              </div>
            </div>
          </template>

          <div v-else class="prompt-detail-empty">
            <ListEmptyState
              :state="emptyState"
              :icon="EditPen"
              title="选择或新建一条 AI 提示词"
              hint="角色类用于设定 Agent 人设与准则，流程类用于协同工作流规范，支持在此直接预览全文。"
              @reset="resetSearch"
            >
              <el-button
                type="primary"
                :icon="Plus"
                data-test="btn-create-prompt-empty"
                @click="openCreateDialog"
              >
                新建 AI 提示词
              </el-button>
            </ListEmptyState>
          </div>
        </div>
      </section>
    </div>

    <PromptManageDialog
      v-if="showEditDialog"
      :prompt="editingPrompt"
      :default-type="newType()"
      @close="onCloseDialog"
      @saved="onCloseDialog"
    />
  </div>
</template>

<style scoped>
.org-prompts-view {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.prompt-workbench {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: row;
  overflow: hidden;
}

.prompt-master {
  width: 288px;
  flex: 0 0 288px;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface-muted);
  border-right: 1px solid var(--color-border);
}

.prompt-master-head {
  flex: none;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-bottom: 1px solid var(--color-border);
}

.prompt-master-actions {
  display: flex;
}

.prompt-type-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-bg);
}

.type-tab {
  height: 22px;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  color: var(--color-text-muted);
  font-family: inherit;
  font-size: var(--text-size-10);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.type-tab.is-active {
  background: var(--color-surface);
  border-color: var(--color-border);
  color: var(--color-text);
  font-weight: 600;
}

.prompt-master-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.prompt-list-empty {
  padding: 12px 4px;
}

.prompt-item {
  position: relative;
  width: 100%;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text);
  text-align: left;
  font-family: inherit;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  line-height: 1.3;
  transition: background-color 0.12s ease-out, border-color 0.12s ease-out;
}

.prompt-item:hover {
  background: var(--color-bg);
}

.prompt-item.is-active {
  background: var(--color-surface);
  border-color: var(--color-border);
}

.prompt-item.is-active::before {
  content: '';
  position: absolute;
  left: -1px;
  top: 5px;
  bottom: 5px;
  width: 2px;
  background: var(--color-accent);
}

.prompt-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.prompt-item-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-size-12);
  font-weight: 600;
}

.prompt-item-sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.prompt-item-desc {
  min-width: 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prompt-item-time {
  flex: none;
  font-size: var(--text-size-10);
  color: var(--color-text-muted);
}

.prompt-detail {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-surface);
}

.prompt-detail-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border);
}

.prompt-detail-meta {
  min-width: 0;
}

.prompt-detail-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.prompt-detail-title {
  margin: 0;
  font-size: var(--text-size-14);
  font-weight: 600;
  color: var(--color-text);
}

.prompt-detail-desc {
  margin: 3px 0 0;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.prompt-detail-sep {
  margin: 0 6px;
}

.prompt-detail-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

.prompt-dirty-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--color-accent);
  flex: none;
}

.prompt-detail-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px;
}

.prompt-detail-body.is-source {
  padding: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.prompt-preview {
  padding: 4px 2px;
}

.prompt-detail-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
}

@media (max-width: 900px) {
  .prompt-workbench {
    flex-direction: column;
  }

  .prompt-master {
    width: 100%;
    flex: 0 0 220px;
    border-right: 0;
    border-bottom: 1px solid var(--color-border);
  }
}
</style>
