<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Document, Folder, FolderOpened } from '@element-plus/icons-vue'
import { getFileTree } from '../../api/files'
import { normalizeWorkspacePath } from '../../shared/utils/workspacePath'
import type { FileTreeNode } from './types'

interface BreadcrumbSegment {
  key: string
  label: string
  // Relative path of this segment itself (used to highlight it inside its parent listing)
  path: string
  // Parent directory path to browse in popover when this segment is clicked
  browseDir: string
  isFile: boolean
  isRoot?: boolean
}

const props = withDefaults(
  defineProps<{
    projectId: number
    worktreeId?: number
    projectName?: string
    filePath: string
    external?: boolean
  }>(),
  {
    worktreeId: 0,
    projectName: '',
    external: false,
  },
)

const emit = defineEmits<{
  select: [path: string]
  'open-filetree': []
}>()

const normalizedPath = computed(() => normalizeWorkspacePath(props.filePath))

const segments = computed<BreadcrumbSegment[]>(() => {
  const path = normalizedPath.value
  if (!path) return []

  if (props.external) {
    const parts = path.split('/').filter(Boolean)
    const items: BreadcrumbSegment[] = []
    if (path.startsWith('/')) {
      items.push({ key: 'ext-root', label: '/', path: '/', browseDir: '', isFile: false, isRoot: true })
    }
    parts.forEach((part, idx) => {
      items.push({
        key: `ext-${idx}-${part}`,
        label: part,
        path: '',
        browseDir: '',
        isFile: idx === parts.length - 1,
      })
    })
    return items
  }

  const parts = path.split('/').filter(Boolean)
  const items: BreadcrumbSegment[] = [
    {
      key: 'root',
      label: props.projectName || '工作区',
      path: '',
      browseDir: '',
      isFile: false,
      isRoot: true,
    },
  ]

  let accum = ''
  parts.forEach((part, idx) => {
    const parentDir = accum
    accum = accum ? `${accum}/${part}` : part
    const isLast = idx === parts.length - 1
    items.push({
      key: `seg-${idx}-${accum}`,
      label: part,
      path: accum,
      browseDir: parentDir,
      isFile: isLast,
    })
  })
  return items
})

const openKey = ref<string | null>(null)
const activeSegmentPath = ref('')
const currentBrowseDir = ref('')
const entries = ref<FileTreeNode[]>([])
const loading = ref(false)
const loadError = ref('')
let popoverMenuEl: HTMLElement | null = null
let requestSeq = 0

function setPopoverMenuEl(el: unknown) {
  popoverMenuEl = el instanceof HTMLElement ? el : null
}

watch(
  () => [props.projectId, props.worktreeId, props.filePath],
  () => {
    openKey.value = null
    activeSegmentPath.value = ''
  },
)

async function scrollActiveEntryIntoView() {
  await nextTick()
  const activeEl = popoverMenuEl?.querySelector('.breadcrumb-menu-item.is-active') as HTMLElement | null
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block: 'nearest' })
  }
}

async function fetchDir(dir: string, options?: { clearEntries?: boolean; scrollToActive?: boolean }) {
  const seq = ++requestSeq
  currentBrowseDir.value = dir
  if (options?.clearEntries) {
    entries.value = []
  }
  loading.value = true
  loadError.value = ''
  try {
    const nodes = await getFileTree(props.projectId, dir || undefined, props.worktreeId || undefined)
    if (seq !== requestSeq) return
    entries.value = nodes
    if (options?.scrollToActive) {
      await scrollActiveEntryIntoView()
    }
  } catch (err) {
    if (seq !== requestSeq) return
    entries.value = []
    loadError.value = err instanceof Error ? err.message : '读取目录失败'
  } finally {
    if (seq === requestSeq) {
      loading.value = false
    }
  }
}

function handleSegmentClick(seg: BreadcrumbSegment) {
  if (props.external || seg.isRoot) return
  if (openKey.value === seg.key) {
    openKey.value = null
    activeSegmentPath.value = ''
    return
  }
  openKey.value = seg.key
  activeSegmentPath.value = seg.path
  void fetchDir(seg.browseDir, { clearEntries: true, scrollToActive: true })
}

function goParentDir() {
  const dir = currentBrowseDir.value
  if (!dir) return
  const slash = dir.lastIndexOf('/')
  void fetchDir(slash >= 0 ? dir.slice(0, slash) : '')
}

function handleNodeClick(node: FileTreeNode) {
  if (node.isDir) {
    void fetchDir(node.path)
    return
  }
  openKey.value = null
  emit('select', node.path)
}

function handleDocumentClick(event: MouseEvent) {
  if (!openKey.value) return
  const path = typeof event.composedPath === 'function' ? event.composedPath() : []
  if (path.some((node) => node instanceof HTMLElement && (node.dataset?.test === 'breadcrumb-popover' || node.dataset?.test === 'file-breadcrumb-bar'))) {
    return
  }
  const target = event.target as HTMLElement | null
  if (!target || !document.contains(target)) return
  if (target.closest('[data-test="breadcrumb-popover"]') || target.closest('[data-test="file-breadcrumb-bar"]')) {
    return
  }
  openKey.value = null
}

function handleDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && openKey.value) {
    openKey.value = null
  }
}

onMounted(() => {
  document.addEventListener('click', handleDocumentClick)
  document.addEventListener('keydown', handleDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleDocumentClick)
  document.removeEventListener('keydown', handleDocumentKeydown)
})
</script>

<template>
  <nav
    class="file-breadcrumb-bar"
    aria-label="文件路径面包屑"
    data-test="file-breadcrumb-bar"
  >
    <div class="breadcrumb-scroll">
      <template v-for="(seg, idx) in segments" :key="seg.key">
        <span
          v-if="idx > 0 && !(props.external && idx === 1 && segments[0]?.label === '/')"
          class="breadcrumb-sep"
          aria-hidden="true"
        >
          /
        </span>

        <span
          v-if="props.external"
          class="breadcrumb-seg is-readonly"
          :class="{ 'is-current': seg.isFile }"
          title="工作区之外的文件"
          data-test="breadcrumb-segment"
        >
          {{ seg.label }}
        </span>

        <span
          v-else-if="seg.isRoot"
          class="breadcrumb-seg is-readonly is-root"
          :title="seg.label"
          data-test="breadcrumb-root"
        >
          <el-icon class="breadcrumb-root-icon"><FolderOpened /></el-icon>
          <span class="breadcrumb-label">{{ seg.label }}</span>
        </span>

        <el-popover
          v-else
          :visible="openKey === seg.key"
          trigger="click"
          placement="bottom-start"
          :width="260"
          :show-arrow="false"
          :teleported="true"
        >
          <template #reference>
            <button
              type="button"
              class="breadcrumb-seg is-clickable"
              :class="{ 'is-current': seg.isFile, 'is-open': openKey === seg.key }"
              :title="seg.isFile ? `${normalizedPath}（点击切换同级文件）` : `${seg.path}（点击切换同级目录或文件）`"
              :data-test="seg.isFile ? 'breadcrumb-file' : 'breadcrumb-dir'"
              @click.stop="handleSegmentClick(seg)"
            >
              <span class="breadcrumb-label">{{ seg.label }}</span>
            </button>
          </template>

          <div
            v-if="openKey === seg.key"
            :ref="setPopoverMenuEl"
            class="breadcrumb-menu"
            data-test="breadcrumb-popover"
            @click.stop
          >
            <div class="breadcrumb-menu-head">
              <button
                v-if="currentBrowseDir"
                type="button"
                class="breadcrumb-menu-up"
                title="返回上级目录"
                data-test="breadcrumb-up-btn"
                @click.stop="goParentDir"
              >
                ..
              </button>
              <span class="breadcrumb-menu-path font-mono" :title="currentBrowseDir || '/'">
                {{ currentBrowseDir || '/' }}
              </span>
              <button
                type="button"
                class="breadcrumb-menu-close"
                aria-label="关闭目录列表"
                @click.stop="openKey = null"
              >
                ×
              </button>
            </div>

            <div v-if="loading && entries.length === 0" class="breadcrumb-menu-state">正在加载…</div>
            <div v-else-if="loadError" class="breadcrumb-menu-state is-error">
              {{ loadError }}
            </div>
            <div v-else-if="entries.length === 0" class="breadcrumb-menu-state">空目录</div>
            <ul
              v-else
              class="breadcrumb-menu-list"
              :class="{ 'is-loading': loading }"
            >
              <li v-for="node in entries" :key="node.path">
                <button
                  type="button"
                  class="breadcrumb-menu-item"
                  :class="{ 'is-active': node.path === activeSegmentPath || (!node.isDir && node.path === normalizedPath) }"
                  data-test="breadcrumb-menu-item"
                  :data-path="node.path"
                  @click.stop="handleNodeClick(node)"
                >
                  <el-icon class="breadcrumb-item-icon">
                    <Folder v-if="node.isDir" />
                    <Document v-else />
                  </el-icon>
                  <span class="breadcrumb-item-name">{{ node.name }}</span>
                </button>
              </li>
            </ul>
          </div>
        </el-popover>
      </template>
    </div>

    <div class="breadcrumb-actions">
      <el-button
        link
        size="small"
        :icon="Folder"
        data-test="breadcrumb-filetree-btn"
        title="返回文件树面板"
        @click="emit('open-filetree')"
      >
        文件树
      </el-button>
    </div>
  </nav>
</template>

<style scoped>
.file-breadcrumb-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 28px;
  min-height: 28px;
  padding: 0 8px;
  background: var(--color-surface-muted);
  border-bottom: 1px solid var(--color-border);
  flex-shrink: 0;
  box-sizing: border-box;
}

.breadcrumb-scroll {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: 1;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.breadcrumb-scroll::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.breadcrumb-sep {
  color: var(--color-text-muted);
  font-size: var(--text-size-11);
  opacity: 0.6;
  user-select: none;
  flex-shrink: 0;
}

.breadcrumb-seg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 4px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  font-size: var(--text-size-11);
  white-space: nowrap;
  flex-shrink: 0;
  transition: background-color 0.12s ease-out, color 0.12s ease-out;
}

.breadcrumb-seg.is-clickable {
  cursor: pointer;
}

.breadcrumb-seg.is-clickable:hover,
.breadcrumb-seg.is-open {
  background: var(--color-surface);
  color: var(--color-text);
}

.breadcrumb-seg.is-current {
  color: var(--color-text);
  font-weight: 600;
}

.breadcrumb-root-icon {
  font-size: var(--text-size-12);
  flex-shrink: 0;
}

.breadcrumb-actions {
  display: inline-flex;
  align-items: center;
  padding-left: 8px;
  border-left: 1px solid var(--color-border);
  flex-shrink: 0;
}

.breadcrumb-menu {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 280px;
}

.breadcrumb-menu-head {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--color-border);
}

.breadcrumb-menu-up,
.breadcrumb-menu-close {
  border: none;
  background: transparent;
  color: var(--color-text-muted);
  font-size: var(--text-size-11);
  padding: 2px 4px;
  border-radius: var(--radius);
  cursor: pointer;
  flex-shrink: 0;
}

.breadcrumb-menu-up:hover,
.breadcrumb-menu-close:hover {
  background: var(--color-surface-muted);
  color: var(--color-text);
}

.breadcrumb-menu-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.breadcrumb-menu-state {
  padding: 8px 4px;
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  text-align: center;
}

.breadcrumb-menu-state.is-error {
  color: var(--color-danger);
}

.breadcrumb-menu-list {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  transition: opacity 0.12s ease-out;
}

.breadcrumb-menu-list.is-loading {
  opacity: 0.6;
  pointer-events: none;
}

.breadcrumb-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text);
  font-size: var(--text-size-12);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease-out, color 0.12s ease-out;
}

.breadcrumb-menu-item:hover {
  background: var(--color-surface-muted);
}

.breadcrumb-menu-item.is-active {
  background: var(--color-accent-soft);
  color: var(--color-accent);
  font-weight: 600;
}

.breadcrumb-item-icon {
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  flex-shrink: 0;
}

.breadcrumb-menu-item.is-active .breadcrumb-item-icon {
  color: var(--color-accent);
}

.breadcrumb-item-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
