<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { Refresh } from '@element-plus/icons-vue'
import EntityFormDialog from '../../../shared/components/EntityFormDialog.vue'
import SearchableSelect from '../../../shared/components/SearchableSelect.vue'
import { embeddingModelOptionsById, modelOptionsById } from '../../../shared/utils/modelOptions'
import { useMemoriesStore } from '../../../stores/memories'
import { useModelsStore } from '../../../stores/models'
import type { MemoryPolicyConfig } from '../../../api/memories'

const emit = defineEmits<{
  cancel: []
  saved: [policy: MemoryPolicyConfig]
}>()

const memoriesStore = useMemoriesStore()
const modelsStore = useModelsStore()
const saving = ref(false)

const form = reactive<MemoryPolicyConfig>({
  enabled: true,
  embeddingModelId: 0,
  autoRecall: true,
  recallTopK: 5,
  recallMinScore: 0.22,
  autoExtract: false,
  extractModelId: 0,
})

const embeddingOptions = computed(() => embeddingModelOptionsById(modelsStore.services))
const llmOptions = computed(() => modelOptionsById(modelsStore.services))

onMounted(async () => {
  await Promise.all([
    modelsStore.services.length === 0 ? modelsStore.load() : Promise.resolve(),
    memoriesStore.loadPolicy(),
  ])
  if (memoriesStore.policy) {
    Object.assign(form, memoriesStore.policy)
  }
})

async function handleReindex() {
  try {
    const res = await memoriesStore.reindexAll()
    ElMessage.success(
      `索引重建完成：共 ${res.total} 条，更新 ${res.updated} 条，跳过 ${res.skipped} 条，失败 ${res.failed} 条`,
    )
  } catch (err: any) {
    ElMessage.error(err?.message || memoriesStore.error || '重建向量索引失败')
  }
}

async function handleSave() {
  if (saving.value) return
  saving.value = true
  try {
    const saved = await memoriesStore.savePolicy({
      enabled: form.enabled,
      embeddingModelId: Number(form.embeddingModelId) || 0,
      autoRecall: form.autoRecall,
      recallTopK: Number(form.recallTopK) || 5,
      recallMinScore: Number(form.recallMinScore) || 0.22,
      autoExtract: form.autoExtract,
      extractModelId: Number(form.extractModelId) || 0,
    })
    ElMessage.success('记忆策略配置已保存')
    emit('saved', saved)
  } catch (err: any) {
    ElMessage.error(err?.message || memoriesStore.error || '保存记忆策略失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <EntityFormDialog
    title="智能体记忆策略设置"
    subtitle="配置自动召回注入、Embedding 向量混合检索及对话结束后异步提炼模型。"
    :saving="saving"
    save-test="btn-save-memory-policy"
    :width="640"
    data-test="memory-policy-dialog"
    @save="handleSave"
    @cancel="emit('cancel')"
  >
    <template #head-extra>
      <el-button
        size="small"
        :icon="Refresh"
        :loading="memoriesStore.reindexing"
        data-test="btn-reindex-memories-dialog"
        @click="handleReindex"
      >
        重建向量索引
      </el-button>
    </template>

    <el-form :model="form" label-position="top" @submit.prevent="handleSave">
      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">
            <span class="entity-section-num font-mono">01</span>
            <span>系统总开关与自动召回</span>
          </h3>
        </header>

        <div class="entity-switch-row">
          <div>
            <div class="entity-switch-title">启用智能体记忆系统</div>
            <div class="entity-switch-desc">
              向平台 MCP 网关暴露内置记忆工具（memory_search / memory_save / memory_get / memory_update / memory_delete）。
            </div>
          </div>
          <el-switch v-model="form.enabled" data-test="switch-memory-enabled" />
        </div>

        <div class="entity-switch-row mt-3">
          <div>
            <div class="entity-switch-title">对话前自动召回（Auto Recall）</div>
            <div class="entity-switch-desc">
              在内置 Agent 与 AI 助手发送用户消息前，自动按关联度检索 Top-K 记忆并注入系统上下文。
            </div>
          </div>
          <el-switch v-model="form.autoRecall" data-test="switch-memory-auto-recall" />
        </div>

        <div class="entity-grid-2 mt-3">
          <el-form-item label="单次召回上限（Top-K）">
            <el-input-number v-model="form.recallTopK" :min="1" :max="20" :step="1" />
          </el-form-item>

          <el-form-item label="最低相关性阈值（0 ~ 1）">
            <el-input-number v-model="form.recallMinScore" :min="0" :max="1" :step="0.05" :precision="2" />
          </el-form-item>
        </div>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">
            <span class="entity-section-num font-mono">02</span>
            <span>混合向量检索（Embedding）</span>
          </h3>
        </header>

        <el-form-item label="Embedding 模型（可选）">
          <SearchableSelect
            v-model="form.embeddingModelId"
            :options="embeddingOptions"
            placeholder="留空则使用关键词 + 重要度排序（可随时补配）"
            clearable
            data-test="select-memory-embedding-model"
          />
          <p class="entity-field-hint">
            绑定模型后将以 SQLite BLOB 存储向量并用纯 Go 余弦相似度 + 关键词混合打分；变更模型后建议点击右上角「重建向量索引」。
          </p>
        </el-form-item>
      </section>

      <section class="entity-form-section">
        <header class="entity-section-head">
          <h3 class="entity-section-title">
            <span class="entity-section-num font-mono">03</span>
            <span>对话后自动记忆提炼（Auto Extract）</span>
          </h3>
        </header>

        <div class="entity-switch-row">
          <div>
            <div class="entity-switch-title">开启轮次结束后异步提炼</div>
            <div class="entity-switch-desc">
              每轮对话（含 AI 助手、内置 Agent 与外部编码 Agent）结束后，在后台异步抽取高价值用户偏好、架构决策与排障经验并脱敏入库。
            </div>
          </div>
          <el-switch v-model="form.autoExtract" data-test="switch-memory-auto-extract" />
        </div>

        <el-form-item label="提炼所用 LLM 模型" class="mt-3">
          <SearchableSelect
            v-model="form.extractModelId"
            :options="llmOptions"
            placeholder="选择轻量高速的模型用于后台提炼（开启自动提炼时必填）"
            clearable
            data-test="select-memory-extract-model"
          />
        </el-form-item>
      </section>
    </el-form>
  </EntityFormDialog>
</template>
