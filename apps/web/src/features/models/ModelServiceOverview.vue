<script setup lang="ts">
// ModelServiceOverview: lightweight overview page shown when the user selects
// the "模型服务" parent node in SettingsModal.
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import { ArrowRight, Box, Plus } from '@element-plus/icons-vue'
import { useModelsStore } from '../../stores/models'
import type { ServiceDto } from '../../api/models'
import ListEmptyState from '../../shared/components/ListEmptyState.vue'

const emit = defineEmits<{
  select: [serviceId: number]
  create: []
}>()

const models = useModelsStore()
const { services, loading } = storeToRefs(models)

const togglingId = ref<number | null>(null)

const totalServices = computed(() => services.value.length)
const enabledServices = computed(() => services.value.filter((s) => s.enabled).length)
const totalModels = computed(() =>
  services.value.reduce((sum, s) => sum + (s.models?.length ?? 0), 0),
)
const enabledModels = computed(() =>
  services.value.reduce(
    (sum, s) => sum + (s.models?.filter((m) => m.enabled).length ?? 0),
    0,
  ),
)

function serviceEnabledModelCount(service: ServiceDto): number {
  return service.models?.filter((m) => m.enabled).length ?? 0
}

async function toggleServiceEnabled(service: ServiceDto, nextEnabled: boolean) {
  if (togglingId.value === service.id) return
  togglingId.value = service.id
  try {
    const ok = await models.saveService(
      {
        name: service.name,
        baseUrl: service.baseUrl,
        apiKey: '',
        enabled: nextEnabled,
      },
      service.id,
    )
    if (ok) {
      ElMessage.success(nextEnabled ? `已启用服务「${service.name}」` : `已停用服务「${service.name}」`)
    }
  } finally {
    togglingId.value = null
  }
}
</script>

<template>
  <div class="models-overview" data-test="models-overview">
    <div v-if="services.length === 0" class="models-overview-empty">
      <ListEmptyState
        :state="loading ? 'loading' : 'empty'"
        :icon="Box"
        title="暂未配置模型服务"
        hint="接入 OpenAI、DeepSeek、Ollama 等兼容 API 后，即可统一管理对话与向量模型。"
      >
        <el-button
          type="primary"
          :icon="Plus"
          data-test="btn-create-service-overview-empty"
          @click="emit('create')"
        >
          新增服务
        </el-button>
      </ListEmptyState>
    </div>

    <div v-else class="models-overview-scroll">
      <!-- Compact summary row -->
      <div class="models-overview-stats">
        <div class="overview-stat-card">
          <span class="overview-stat-label">模型服务</span>
          <span class="overview-stat-value tabular-nums">
            {{ enabledServices }}<span class="overview-stat-total"> / {{ totalServices }}</span>
          </span>
          <span class="overview-stat-hint">已启用 / 总计</span>
        </div>
        <div class="overview-stat-card">
          <span class="overview-stat-label">可用模型</span>
          <span class="overview-stat-value tabular-nums">
            {{ enabledModels }}<span class="overview-stat-total"> / {{ totalModels }}</span>
          </span>
          <span class="overview-stat-hint">已启用 / 总计</span>
        </div>
      </div>

      <!-- Service list card -->
      <article class="surface-card space-y-3">
        <header class="surface-card-head">
          <div>
            <h3 class="surface-card-title">已接入服务</h3>
            <p class="surface-card-desc">快速查看各模型服务的启用状态与模型数量，点击行进入详细管理。</p>
          </div>
          <el-button
            type="primary"
            size="small"
            :icon="Plus"
            data-test="btn-create-service-overview"
            @click="emit('create')"
          >
            新增服务
          </el-button>
        </header>

        <div class="overview-service-list">
          <div
            v-for="srv in services"
            :key="srv.id"
            class="overview-service-row"
            :data-test="`overview-service-row-${srv.id}`"
            @click="emit('select', srv.id)"
          >
            <div class="overview-service-main">
              <span
                class="status-dot-sm"
                :class="srv.enabled ? '' : 'status-dot-sm--muted'"
              />
              <div class="overview-service-info">
                <div class="overview-service-title-line">
                  <span class="overview-service-name truncate">{{ srv.name }}</span>
                  <span
                    v-if="!srv.enabled"
                    class="entity-id-chip"
                  >已停用</span>
                </div>
                <span class="overview-service-url font-mono truncate">{{ srv.baseUrl }}</span>
              </div>
            </div>

            <div class="overview-service-meta">
              <span class="overview-service-count tabular-nums">
                {{ serviceEnabledModelCount(srv) }} / {{ srv.models?.length ?? 0 }} 模型
              </span>
              <div @click.stop>
                <el-switch
                  :model-value="srv.enabled"
                  size="small"
                  :loading="togglingId === srv.id"
                  :aria-label="`切换 ${srv.name} 启用状态`"
                  :data-test="`overview-service-toggle-${srv.id}`"
                  @change="toggleServiceEnabled(srv, $event as boolean)"
                />
              </div>
              <el-button
                link
                size="small"
                :data-test="`overview-service-enter-${srv.id}`"
                @click.stop="emit('select', srv.id)"
              >
                管理
                <el-icon class="ml-0.5"><ArrowRight /></el-icon>
              </el-button>
            </div>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.models-overview {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.models-overview-empty {
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.models-overview-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px var(--page-pad-x);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.models-overview-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.overview-stat-card {
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.overview-stat-label {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
  font-weight: 500;
}

.overview-stat-value {
  font-size: var(--text-size-18);
  font-weight: 600;
  color: var(--color-text);
  line-height: 1.3;
}

.overview-stat-total {
  font-size: var(--text-size-13);
  font-weight: 400;
  color: var(--color-text-muted);
}

.overview-stat-hint {
  font-size: var(--text-size-10);
  color: var(--color-text-muted);
}

.overview-service-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--color-surface);
}

.overview-service-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border);
  cursor: pointer;
  transition: background-color 0.12s ease-out;
}

.overview-service-row:last-child {
  border-bottom: none;
}

.overview-service-row:hover {
  background: var(--color-surface-muted);
}

.overview-service-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 auto;
}

.overview-service-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.overview-service-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.overview-service-name {
  font-size: var(--text-size-13);
  font-weight: 600;
  color: var(--color-text);
}

.overview-service-url {
  font-size: var(--text-size-11);
  color: var(--color-text-muted);
}

.overview-service-meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.overview-service-count {
  font-size: var(--text-size-12);
  color: var(--color-text-muted);
  white-space: nowrap;
}
</style>
