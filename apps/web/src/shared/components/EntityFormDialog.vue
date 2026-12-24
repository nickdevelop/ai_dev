<script setup lang="ts">
// EntityFormDialog: the shared shell for create / edit forms across the platform.
//
// Every "新增 / 编辑 X" form in the workbench is the same object: a dialog whose
// header carries a title and optional record id, and whose footer carries a
// cancel / save pair. Element Plus owns the panel, the backdrop, the focus trap
// and Esc dismissal; this component owns the parts that must read identically
// in every module.
//
// Layout classes for slot content live in `shared/styles/entity-editor.css` —
// slot content compiles in the caller's scope, so a scoped block here would not
// reach it.
import { ref } from 'vue'

const props = withDefaults(
  defineProps<{
    title: string
    subtitle?: string
    /** Record id shown as a chip next to the title; omitted for creation. */
    identifier?: number | string | null
    /** 主动作按钮的文字。平台默认「保存」（保存并关闭）。 */
    saveLabel?: string
    saving?: boolean
    /** §2.7 只承认三档弹窗宽度：480（短表）/ 640（默认）/ 720（宽表）。 */
    width?: 480 | 640 | 720
    /** `data-test` for the save button, so specs keep their selectors. */
    saveTest?: string
  }>(),
  {
    subtitle: '',
    saveLabel: '保存',
    identifier: null,
    saving: false,
    width: 640,
    saveTest: '',
  },
)

const emit = defineEmits<{
  save: []
  cancel: []
}>()

const visible = ref(true)

function close() {
  visible.value = false
}

defineExpose({ close })
</script>

<template>
  <el-dialog
    v-model="visible"
    class="entity-dialog"
    :width="width"
    append-to-body
    :close-on-click-modal="false"
    v-bind="$attrs"
    @closed="emit('cancel')"
  >
    <template #header>
      <div class="entity-dialog-head">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h2 class="entity-dialog-title">{{ title }}</h2>
            <span v-if="identifier !== null && identifier !== ''" class="entity-id-chip font-mono">
              #{{ identifier }}
            </span>
          </div>
          <p v-if="subtitle" class="entity-dialog-subtitle">{{ subtitle }}</p>
        </div>
        <slot name="head-extra" />
      </div>
    </template>

    <slot />

    <template #footer>
      <div class="entity-dialog-foot">
        <div class="entity-dialog-actions">
          <!-- 全平台同一对动作：取消 = 关闭不保存，保存 = 保存数据。 -->
          <el-button @click="close">取消</el-button>
          <el-button type="primary" :loading="saving" :data-test="saveTest" @click="emit('save')">
            {{ saveLabel }}
          </el-button>
        </div>
      </div>
    </template>
  </el-dialog>
</template>
