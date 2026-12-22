<script setup lang="ts">
import type { ChangeFolderGroup } from './types'
import { getChangeFileKind, getChangeStatusLabel } from './changeTreeUtil'

const props = withDefaults(
  defineProps<{
    groups: ChangeFolderGroup[]
    activePath?: string
    expandedPaths: Set<string>
    isStaged?: boolean
    showActions?: boolean
  }>(),
  {
    isStaged: false,
    showActions: false,
  },
)

const emit = defineEmits<{
  select: [path: string]
  toggle: [dirPath: string]
  dragstart: [event: DragEvent, path: string]
  stage: [path: string]
  unstage: [path: string]
  discard: [path: string]
  menu: [anchor: { path: string; x: number; y: number }]
}>()

function isExpanded(dirPath: string): boolean {
  return props.expandedPaths.has(dirPath)
}

function onDragStart(event: DragEvent, path: string) {
  if (event.dataTransfer) {
    event.dataTransfer.setData('text/plain', `@${path}`)
    event.dataTransfer.effectAllowed = 'copy'
  }
  emit('dragstart', event, path)
}

function onFileContextMenu(path: string, event: MouseEvent) {
  emit('menu', { path, x: event.clientX, y: event.clientY })
}
</script>

<template>
  <ul class="change-group-list list-none m-0 p-0 select-none" data-test="change-group-list">
    <li v-for="group in props.groups" :key="group.dirPath" class="change-group-item">
      <!-- Folder group header -->
      <div
        class="change-tree-row is-dir flex items-center gap-1.5 h-7 px-2 rounded cursor-pointer transition-colors text-xs text-platform-text hover:bg-platform-surface-muted"
        data-test="change-group-header"
        @click="emit('toggle', group.dirPath)"
      >
        <span
          class="expand-arrow inline-flex items-center justify-center w-3 text-platform-text-muted transition-transform duration-150"
          :class="{ 'is-open rotate-90': isExpanded(group.dirPath) }"
        >
          <svg viewBox="0 0 16 16" width="9" height="9" fill="currentColor">
            <polygon points="5 3 11 8 5 13" />
          </svg>
        </span>

        <span class="file-icon shrink-0 inline-flex items-center text-platform-text-muted" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
            <path d="M2 3h4l2 2h6v8H2V3z" />
          </svg>
        </span>

        <span class="file-name truncate flex-1 font-mono" :title="group.dirPath === '.' ? '根目录' : group.dirPath">
          {{ group.dirName }}
        </span>

        <span
          class="count-badge shrink-0 px-1.5 py-0.5 rounded-full text-2xs bg-platform-surface-muted text-platform-text-muted font-mono"
          :title="`${group.files.length} 个文件变更`"
        >
          {{ group.files.length }}
        </span>
      </div>

      <!-- Files in this folder group -->
      <ul
        v-if="isExpanded(group.dirPath)"
        class="change-group-files list-none m-0 p-0"
      >
        <li v-for="file in group.files" :key="file.path" class="change-group-file-item">
          <div
            class="change-tree-row group flex items-center gap-1.5 h-7 px-2 rounded cursor-pointer transition-colors text-xs"
            :class="[
              props.activePath === file.path
                ? 'is-active bg-platform-primary-soft text-platform-primary font-medium'
                : 'text-platform-text hover:bg-platform-surface-muted',
            ]"
            :style="{ paddingLeft: '22px' }"
            draggable="true"
            @click="emit('select', file.path)"
            @dragstart="onDragStart($event, file.path)"
            @contextmenu.prevent="onFileContextMenu(file.path, $event)"
          >
            <span class="expand-arrow-spacer w-3 inline-block"></span>

            <span class="file-icon shrink-0 inline-flex items-center text-platform-text-muted" aria-hidden="true">
              <template v-if="getChangeFileKind(file.name) === 'markdown'">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
                  <rect x="2.5" y="2" width="11" height="12" rx="1" />
                  <path d="M5 6v4l2-2 2 2V6" />
                </svg>
              </template>
              <template v-else-if="getChangeFileKind(file.name) === 'image'">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
                  <rect x="2" y="2" width="12" height="12" rx="1" />
                  <circle cx="5.5" cy="5.5" r="1" />
                  <polyline points="3 13 8 8 13 13" />
                </svg>
              </template>
              <template v-else-if="getChangeFileKind(file.name) === 'code'">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
                  <polyline points="5 4 1 8 5 12" />
                  <polyline points="11 4 15 8 11 12" />
                  <line x1="9.5" y1="2" x2="6.5" y2="14" />
                </svg>
              </template>
              <template v-else-if="getChangeFileKind(file.name) === 'config'">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
                  <circle cx="8" cy="8" r="3" />
                  <path d="M8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.5 1.5M11.5 11.5L13 13M3 13l1.5-1.5M11.5 4.5L13 3" />
                </svg>
              </template>
              <template v-else>
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5">
                  <path d="M3 2h7l3 3v9H3V2z" />
                  <path d="M10 2v3h3" />
                </svg>
              </template>
            </span>

            <span class="file-name truncate flex-1" :title="file.path">
              {{ file.name }}
            </span>

            <!-- Hover Actions -->
            <div
              v-if="props.showActions"
              class="file-actions opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0 transition-opacity"
            >
              <button
                v-if="props.isStaged"
                type="button"
                class="action-btn p-1 rounded text-platform-text-muted hover:text-platform-text hover:bg-platform-surface transition-colors"
                title="取消暂存"
                @click.stop="emit('unstage', file.path)"
              >
                <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="3" y1="8" x2="13" y2="8" />
                </svg>
              </button>
              <template v-else>
                <button
                  type="button"
                  class="action-btn p-1 rounded text-platform-text-muted hover:text-platform-text hover:bg-platform-surface transition-colors"
                  title="暂存更改"
                  @click.stop="emit('stage', file.path)"
                >
                  <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="8" y1="3" x2="8" y2="13" />
                    <line x1="3" y1="8" x2="13" y2="8" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="action-btn p-1 rounded text-platform-text-muted hover:text-platform-danger hover:bg-platform-surface transition-colors"
                  title="放弃更改"
                  @click.stop="emit('discard', file.path)"
                >
                  <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.8">
                    <path d="M3 7v-4h4" />
                    <path d="M3 7a6 6 0 112 5.5" />
                  </svg>
                </button>
              </template>
            </div>

            <!-- File change status badge -->
            <span
              class="git-badge shrink-0 px-1.5 py-0.5 rounded text-2xs font-mono font-semibold"
              :class="getChangeStatusLabel(file.status).class"
              :title="getChangeStatusLabel(file.status).label"
            >
              {{ getChangeStatusLabel(file.status).text }}
            </span>
          </div>
        </li>
      </ul>
    </li>
  </ul>
</template>

<style scoped>
.git-badge {
  line-height: 1.2;
}

.git-modified {
  background: var(--color-warning-soft);
  color: var(--color-warning);
}

.git-added {
  background: var(--color-success-soft);
  color: var(--color-success);
}

.git-deleted {
  background: var(--color-danger-soft);
  color: var(--color-danger);
}

.git-untracked {
  background: var(--color-info-soft);
  color: var(--color-info);
}

.git-renamed {
  background: var(--color-primary-soft);
  color: var(--color-primary);
}
</style>
