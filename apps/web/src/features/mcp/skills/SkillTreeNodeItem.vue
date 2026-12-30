<script setup lang="ts">
import { ref } from 'vue'
import {
  ArrowDown,
  ArrowRight,
  Delete,
  Document,
  DocumentAdd,
  EditPen,
  Folder,
  FolderAdd,
  FolderOpened,
} from '@element-plus/icons-vue'
import type { SkillTreeNode } from '../../../api/skills'

const props = defineProps<{
  node: SkillTreeNode
  depth: number
  selectedPath: string
  canMutate: boolean
}>()

const emit = defineEmits<{
  select: [node: SkillTreeNode]
  createFile: [parentDir: string]
  createDir: [parentDir: string]
  rename: [node: SkillTreeNode]
  remove: [node: SkillTreeNode]
}>()

const expanded = ref(props.depth < 2)

function onClick() {
  if (props.node.type === 'folder') {
    expanded.value = !expanded.value
  } else {
    emit('select', props.node)
  }
}
</script>

<template>
  <div class="skill-tree-item">
    <div
      class="skill-tree-row"
      :class="{ 'is-active': node.type === 'file' && selectedPath === node.path }"
      :style="{ paddingLeft: `${8 + depth * 14}px` }"
      :title="node.path"
      @click="onClick"
    >
      <span v-if="node.type === 'folder'" class="skill-tree-chevron">
        <el-icon><ArrowDown v-if="expanded" /><ArrowRight v-else /></el-icon>
      </span>
      <span v-else class="skill-tree-chevron is-spacer" />

      <el-icon class="skill-tree-icon" :class="{ 'is-folder': node.type === 'folder' }">
        <FolderOpened v-if="node.type === 'folder' && expanded" />
        <Folder v-else-if="node.type === 'folder'" />
        <Document v-else />
      </el-icon>

      <span class="skill-tree-name" :class="{ 'is-binary': node.type === 'file' && node.isText === false }">
        {{ node.name }}
      </span>

      <span v-if="canMutate" class="skill-tree-actions" @click.stop>
        <button
          v-if="node.type === 'folder'"
          type="button"
          class="skill-tree-action"
          title="新建文件"
          @click="emit('createFile', node.path)"
        >
          <el-icon><DocumentAdd /></el-icon>
        </button>
        <button
          v-if="node.type === 'folder'"
          type="button"
          class="skill-tree-action"
          title="新建文件夹"
          @click="emit('createDir', node.path)"
        >
          <el-icon><FolderAdd /></el-icon>
        </button>
        <button
          type="button"
          class="skill-tree-action"
          title="重命名"
          @click="emit('rename', node)"
        >
          <el-icon><EditPen /></el-icon>
        </button>
        <button
          type="button"
          class="skill-tree-action is-danger"
          title="删除"
          @click="emit('remove', node)"
        >
          <el-icon><Delete /></el-icon>
        </button>
      </span>
    </div>

    <template v-if="node.type === 'folder' && expanded && node.children?.length">
      <SkillTreeNodeItem
        v-for="child in node.children"
        :key="child.path"
        :node="child"
        :depth="depth + 1"
        :selected-path="selectedPath"
        :can-mutate="canMutate"
        @select="emit('select', $event)"
        @create-file="emit('createFile', $event)"
        @create-dir="emit('createDir', $event)"
        @rename="emit('rename', $event)"
        @remove="emit('remove', $event)"
      />
    </template>
  </div>
</template>

<style scoped>
.skill-tree-row {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding-right: 6px;
  border-radius: var(--radius);
  cursor: pointer;
  color: var(--color-text);
  font-size: var(--text-size-12);
  user-select: none;
  transition: background-color 0.1s ease-out;
}

.skill-tree-row:hover {
  background: var(--color-surface-muted);
}

.skill-tree-row.is-active {
  background: var(--color-accent-soft, var(--color-surface-muted));
  color: var(--color-accent);
  font-weight: 500;
}

.skill-tree-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  flex: none;
  color: var(--color-text-muted);
  font-size: 11px;
}

.skill-tree-chevron.is-spacer {
  visibility: hidden;
}

.skill-tree-icon {
  flex: none;
  font-size: 13px;
  color: var(--color-text-muted);
}

.skill-tree-icon.is-folder {
  color: var(--color-accent);
}

.skill-tree-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-tree-name.is-binary {
  color: var(--color-text-muted);
}

.skill-tree-actions {
  display: none;
  align-items: center;
  gap: 2px;
  flex: none;
}

.skill-tree-row:hover .skill-tree-actions {
  display: inline-flex;
}

.skill-tree-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: var(--radius);
  background: transparent;
  color: var(--color-text-muted);
  cursor: pointer;
}

.skill-tree-action:hover {
  background: var(--color-bg);
  color: var(--color-text);
}

.skill-tree-action.is-danger:hover {
  color: var(--color-danger, #ef4444);
}
</style>
