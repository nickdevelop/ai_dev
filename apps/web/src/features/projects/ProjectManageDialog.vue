<script setup lang="ts">
// Project creation dialog for one action: register an existing directory or
// create a new one. Display-name editing and git worktree management live on
// the project settings tab; unregister lives on the projects management page.
// The parent owns visibility: it receives `submitted` and `close`.
import { computed, ref, watch } from 'vue'
import { describeApiError, UnauthorizedError } from '../../api/client'
import {
  createProject,
  registerProject,
  updateProjectName,
  type Project,
} from '../../api/projects'
import ServerDirectoryPicker from '../../shared/components/ServerDirectoryPicker.vue'

type DialogKind = 'register' | 'create'

const props = defineProps<{
  kind: DialogKind
}>()

const emit = defineEmits<{
  close: []
  submitted: [kind: DialogKind]
}>()

const dialogError = ref('')
const submitting = ref(false)
const pathInput = ref('')
const nameInput = ref('')
const subDirName = ref('')
const createNewDir = ref(true)
const showDirPicker = ref(false)

// When user types project name, default the sub directory name to it if user hasn't explicitly diverged
let subDirManuallyEdited = false
watch(nameInput, (val) => {
  if (!subDirManuallyEdited && props.kind === 'create') {
    subDirName.value = val.trim().replace(/[\/\\]/g, '-').toLowerCase()
  }
})

function onSubDirInput(val: string) {
  subDirName.value = val
  subDirManuallyEdited = true
}

function onDirectorySelected(path: string) {
  pathInput.value = path
  showDirPicker.value = false
}

const dialogTitle = computed(() => {
  switch (props.kind) {
    case 'register':
      return '打开已有项目目录'
    case 'create':
      return '新建项目'
  }
})

const confirmLabel = computed(() => {
  switch (props.kind) {
    case 'register':
      return '打开'
    case 'create':
      return '确定'
  }
})

const canSubmit = computed(() => {
  if (submitting.value) return false
  if (props.kind === 'register') return pathInput.value.trim() !== ''
  if (!nameInput.value.trim() || !pathInput.value.trim()) return false
  if (createNewDir.value && !subDirName.value.trim()) return false
  return true
})

async function submit() {
  if (!canSubmit.value) return
  const kind = props.kind
  submitting.value = true
  dialogError.value = ''
  try {
    switch (kind) {
      case 'register':
        await registerProject(pathInput.value.trim())
        break
      case 'create': {
        const trimmedPath = pathInput.value.trim()
        const trimmedName = nameInput.value.trim()
        let created: Project
        if (createNewDir.value) {
          const dir = subDirName.value.trim() || trimmedName
          created = await createProject(trimmedPath, dir)
        } else {
          created = await registerProject(trimmedPath)
        }
        if (trimmedName && created.name !== trimmedName) {
          // Creating with a friendly name uses the register/create endpoints
          // plus one display-name update; later edits live on the project
          // settings tab.
          await updateProjectName(created.id, trimmedName)
        }
        break
      }
    }
    emit('submitted', kind)
    emit('close')
  } catch (error) {
    if (error instanceof UnauthorizedError) return // global handler went to login
    dialogError.value = describeApiError(error)
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="true"
    :title="dialogTitle"
    width="480px"
    destroy-on-close
    @update:model-value="(val: boolean) => { if (!val) emit('close') }"
    @close="emit('close')"
  >
    <form class="dialog-form space-y-4" @submit.prevent="submit">
      <template v-if="kind === 'register'">
        <div class="flex flex-col gap-1.5">
          <label for="dialog-path" class="text-xs font-semibold text-platform-text">目录的绝对路径</label>
          <div class="flex items-center gap-2">
            <el-input
              id="dialog-path"
              v-model="pathInput"
              class="flex-1"
              placeholder="例如：/data/projects/my-app"
              autocomplete="off"
              spellcheck="false"
            />
            <el-button
              class="shrink-0"
              @click="showDirPicker = true"
            >
              浏览…
            </el-button>
          </div>
          <p class="hint text-xs text-platform-text-muted">目录必须位于已授权的工作区内；平台只记录路径，不会修改目录内容</p>
        </div>
      </template>

      <template v-else-if="kind === 'create'">
        <div class="flex flex-col gap-1.5">
          <label for="dialog-project-name" class="text-xs font-semibold text-platform-text">
            项目名称 <span class="text-platform-danger">*</span>
          </label>
          <el-input
            id="dialog-project-name"
            v-model="nameInput"
            placeholder="例如：my-awesome-app"
            autocomplete="off"
            spellcheck="false"
          />
          <p class="hint text-xs text-platform-text-muted">在平台工作区和侧边栏中显示的项目友好名称</p>
        </div>

        <div class="flex flex-col gap-1.5">
          <label for="dialog-path" class="text-xs font-semibold text-platform-text">
            项目路径 <span class="text-platform-danger">*</span>
          </label>
          <div class="flex items-center gap-2">
            <el-input
              id="dialog-path"
              v-model="pathInput"
              class="flex-1"
              placeholder="例如：/data/projects"
              autocomplete="off"
              spellcheck="false"
            />
            <el-button
              class="shrink-0"
              @click="showDirPicker = true"
            >
              浏览…
            </el-button>
          </div>
          <p class="hint text-xs text-platform-text-muted">
            {{ createNewDir ? '将在该父目录下创建项目子目录' : '将直接把此目录登记为项目根目录' }}
          </p>
        </div>

        <div class="pt-1 border-t border-platform-border">
          <label class="flex items-center gap-2 text-xs text-platform-text cursor-pointer select-none">
            <input
              v-model="createNewDir"
              type="checkbox"
              class="rounded border-platform-border-strong text-platform-primary focus:ring-platform-primary/30"
            />
            <span class="font-medium">在指定目录下新建项目目录</span>
          </label>
        </div>

        <div v-if="createNewDir" class="flex flex-col gap-1.5 pl-6">
          <label for="dialog-subdir" class="text-xs font-medium text-platform-text-muted">新建目录名</label>
          <el-input
            id="dialog-subdir"
            :model-value="subDirName"
            placeholder="项目目录名"
            autocomplete="off"
            spellcheck="false"
            @update:model-value="onSubDirInput"
          />
          <p class="hint text-xs text-platform-text-muted">
            完整路径将为：<code class="font-mono px-1.5 py-0.5 rounded border border-platform-border bg-platform-surface-muted text-platform-text">{{ pathInput ? `${pathInput.replace(/\/+$/, '')}/${subDirName || '...'}` : `.../${subDirName || ''}` }}</code>
          </p>
        </div>
      </template>

      <el-alert
        v-if="dialogError"
        type="error"
        :title="dialogError"
        :closable="false"
        show-icon
        class="dialog-error"
      />
    </form>

    <template #footer>
      <div class="dialog-actions flex items-center justify-end gap-2.5">
        <el-button
          class="cancel"
          @click="emit('close')"
        >
          取消
        </el-button>
        <el-button
          type="primary"
          class="confirm"
          :disabled="!canSubmit"
          :loading="submitting"
          @click="submit"
        >
          {{ confirmLabel }}
        </el-button>
      </div>
    </template>
  </el-dialog>

  <ServerDirectoryPicker
    v-if="showDirPicker"
    :initial-path="pathInput"
    @close="showDirPicker = false"
    @select="onDirectorySelected"
  />
</template>
