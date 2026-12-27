<script setup lang="ts">
// Appearance & Writing settings section:
// - section="appearance": theme palette, font size tier, built-in font info
// - section="writing": PlantUML render mode & server URL, prompt polish toggle & model
// - section="all" (default): renders both sections for standalone route compatibility
import { computed, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { ElMessage } from 'element-plus'
import { useSettingsStore } from '../../stores/settings'
import { useModelsStore } from '../../stores/models'
import { modelOptionsById } from '../../shared/utils/modelOptions'
import {
  CHAT_MAX_WIDTH_MAX,
  CHAT_MAX_WIDTH_MIN,
  clampChatMaxWidth,
  fontSizes,
  resolveFontSizeKey,
  themes,
} from '../../theme/presets'

const props = withDefaults(
  defineProps<{
    hideHeader?: boolean
    section?: 'appearance' | 'writing' | 'all'
  }>(),
  {
    hideHeader: false,
    section: 'all',
  },
)

const showAppearance = computed(() => props.section === 'all' || props.section === 'appearance')
const showWriting = computed(() => props.section === 'all' || props.section === 'writing')

const settings = useSettingsStore()
const modelsStore = useModelsStore()
const {
  appearance,
  promptPolish,
  promptPolishSaving,
  promptPolishLoading,
  sessionTitle,
  sessionTitleSaving,
  sessionTitleLoading,
  error,
  promptPolishError,
  sessionTitleError,
} = storeToRefs(settings)
const DEFAULT_PLANTUML_SERVER_URL = 'https://www.plantuml.com/plantuml'

const PLANTUML_MODES = [
  { value: 'local', label: '离线渲染（本地）' },
  { value: 'online', label: '在线渲染（服务器）' },
] as const

onMounted(() => {
  void settings.loadAppearance()
  void settings.loadPromptPolish()
  void settings.loadSessionTitle()
  if (modelsStore.services.length === 0) {
    void modelsStore.load()
  }
})

const usableModelOptions = computed(() => modelOptionsById(modelsStore.services))

watch(error, (message) => {
  if (message) ElMessage.error(message)
})
watch(promptPolishError, (message) => {
  if (message) ElMessage.error(message)
})
watch(sessionTitleError, (message) => {
  if (message) ElMessage.error(message)
})

const themeKey = computed(() => appearance.value.theme)
const fontSizeKey = computed(() => resolveFontSizeKey(appearance.value.fontSize))
const plantumlMode = computed(() => appearance.value.plantumlMode || 'local')
const chatMaxWidthInput = ref(String(clampChatMaxWidth(appearance.value.chatMaxWidth)))

watch(
  () => appearance.value.chatMaxWidth,
  (val) => {
    chatMaxWidthInput.value = String(clampChatMaxWidth(val))
  },
)

function onChatMaxWidthCommit() {
  const raw = chatMaxWidthInput.value.trim()
  const current = clampChatMaxWidth(appearance.value.chatMaxWidth)
  const next = raw === '' ? current : clampChatMaxWidth(raw)
  chatMaxWidthInput.value = String(next)
  if (next !== current) {
    void settings.saveAppearance({ chatMaxWidth: next })
  }
}

function onThemeChange(key: string | number | boolean | undefined) {
  if (String(key) !== appearance.value.theme) void settings.saveAppearance({ theme: String(key) })
}

function onFontSizeChange(key: string | number | boolean | undefined) {
  const opt = fontSizes.find((entry) => entry.key === String(key))
  if (!opt) return
  if (appearance.value.fontSize !== opt.value) void settings.saveAppearance({ fontSize: opt.value })
}

function onPlantumlModeChange(mode: string | number | boolean | undefined) {
  const next = String(mode) as 'local' | 'online'
  if (appearance.value.plantumlMode !== next) void settings.saveAppearance({ plantumlMode: next })
}

function onPlantumlServerUrlChange(value: string) {
  void settings.saveAppearance({ plantumlServerUrl: value.trim() })
}

const promptPolishModelValue = computed(() =>
  promptPolish.value.modelId > 0 ? promptPolish.value.modelId : undefined,
)

async function onPromptPolishToggle(checked: boolean) {
  if (checked === promptPolish.value.enabled) return
  const ok = await settings.savePromptPolish({
    enabled: checked,
    modelId: promptPolish.value.modelId,
  })
  if (!ok) {
    ElMessage.error(settings.promptPolishError || '保存提示词润色设置失败')
  }
}

async function onPromptPolishModelChange(value: number | undefined) {
  const nextModelId = typeof value === 'number' && value > 0 ? value : 0
  if (nextModelId === promptPolish.value.modelId) return
  const ok = await settings.savePromptPolish({
    enabled: promptPolish.value.enabled,
    modelId: nextModelId,
  })
  if (!ok) {
    ElMessage.error(settings.promptPolishError || '保存提示词润色模型失败')
  }
}

const sessionTitleModelValue = computed(() =>
  sessionTitle.value.modelId > 0 ? sessionTitle.value.modelId : undefined,
)

async function onSessionTitleModelChange(value: number | undefined) {
  const nextModelId = typeof value === 'number' && value > 0 ? value : 0
  if (nextModelId === sessionTitle.value.modelId) return
  const ok = await settings.saveSessionTitle({ modelId: nextModelId })
  if (!ok) {
    ElMessage.error(settings.sessionTitleError || '保存会话标题模型失败')
  }
}
</script>

<template>
  <section class="appearance-settings" :aria-label="props.section === 'writing' ? '文档与写作设置' : '外观设置'">
    <header v-if="!props.hideHeader" class="page-header">
      <div class="page-header-left">
        <div class="page-title-row">
          <h1 class="page-title">外观</h1>
        </div>
        <p class="page-subtitle">
          自定义工作台的主题配色、显示字号以及 PlantUML 架构图渲染方式
        </p>
      </div>
    </header>

    <div class="page-scroll-body">
      <!-- Theme Palette -->
      <section v-if="showAppearance" class="surface-card" aria-labelledby="appearance-theme-title">
        <header class="surface-card-head surface-card-head-split">
          <div>
            <h2 id="appearance-theme-title" class="surface-card-title">主题配色</h2>
            <p class="surface-card-desc">选择符合您视觉习惯的配色体系，支持明亮浅色与低眩光暖冷色系</p>
          </div>
          <el-tag type="primary" disable-transitions>即时生效</el-tag>
        </header>
        <div class="form-measure">
          <el-radio-group
            class="theme-grid"
            :model-value="themeKey"
            @change="onThemeChange"
          >
            <el-radio
              v-for="theme in themes"
              :key="theme.key"
              :value="theme.key"
              border
              class="option-card theme-card"
              :data-theme-option="theme.key"
            >
              <div class="theme-body">
                <div
                  class="swatch-preview"
                  :style="{
                    background: theme.previewGradient || theme.colors.bg,
                    borderColor: theme.colors.borderStrong,
                  }"
                >
                  <div class="swatch-top">
                    <span
                      class="swatch-glyph"
                      :style="{ color: theme.colors.text, background: theme.colors.surface }"
                    >
                      Aa
                    </span>
                    <span class="swatch-dot" :style="{ background: theme.colors.primary }"></span>
                  </div>
                  <span class="swatch-rule" :style="{ background: theme.colors.border }"></span>
                </div>
                <span class="theme-label">{{ theme.label }}</span>
              </div>
            </el-radio>
          </el-radio-group>
        </div>
      </section>

      <!-- Display Font Size & Built-in Font Stack -->
      <section v-if="showAppearance" class="surface-card surface-card--rows" aria-labelledby="appearance-font-title">
        <div class="setting-row">
          <div class="setting-row-meta">
            <h2 id="appearance-font-title" class="surface-card-title">字号</h2>
            <p class="surface-card-desc">控制全平台界面字体基准大小，各区域文本会按比例缩放</p>
          </div>
          <div class="setting-row-control">
            <el-radio-group
              class="font-size-row"
              data-font-size
              :model-value="fontSizeKey"
              @change="onFontSizeChange"
            >
              <el-radio
                v-for="opt in fontSizes"
                :key="opt.key"
                :value="opt.key"
                border
                class="option-card font-size-option"
                :data-font-size-option="opt.key"
              >
                {{ opt.label }}
              </el-radio>
            </el-radio-group>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row-meta">
            <h2 id="appearance-chat-width-title" class="surface-card-title">会话内容最大宽度</h2>
            <p class="surface-card-desc">限制消息流与底部输入区的最大宽度（600～960 px），不影响会话顶栏</p>
          </div>
          <div class="setting-row-control">
            <el-input
              v-model="chatMaxWidthInput"
              type="number"
              class="chat-max-width-input font-mono"
              :min="CHAT_MAX_WIDTH_MIN"
              :max="CHAT_MAX_WIDTH_MAX"
              step="10"
              aria-label="会话内容最大宽度（px）"
              data-test="chat-max-width-input"
              @blur="onChatMaxWidthCommit"
              @keydown.enter.prevent="onChatMaxWidthCommit"
            >
              <template #append>px</template>
            </el-input>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row-meta">
            <div class="setting-row-title">内置字体栈</div>
            <p class="surface-card-desc">离线内置西文/代码与中文字体，零外网请求依赖</p>
          </div>
          <div class="setting-row-control">
            <code class="mono-pill font-mono">Google Sans Code · Noto Sans SC</code>
          </div>
        </div>
      </section>

      <!-- PlantUML Rendering Mode -->
      <section v-if="showWriting" class="surface-card surface-card--rows" aria-labelledby="appearance-plantuml-title">
        <header class="surface-card-head surface-card-head-split">
          <div>
            <h2 id="appearance-plantuml-title" class="surface-card-title">PlantUML 渲染模式</h2>
            <p class="surface-card-desc">
              对话或文档中的时序图与架构图渲染引擎设置，支持本地离线生成或私有服务器
            </p>
          </div>
          <el-tag type="primary" disable-transitions>即时生效</el-tag>
        </header>
        <div class="setting-row">
          <div class="setting-row-meta">
            <div class="setting-row-title">渲染引擎</div>
            <p class="surface-card-desc">离线模式在浏览器本地编译无数据外传；在线模式适合复杂图表</p>
          </div>
          <div class="setting-row-control">
            <el-radio-group
              class="mode-row"
              :model-value="plantumlMode"
              @change="onPlantumlModeChange"
            >
              <el-radio
                v-for="mode in PLANTUML_MODES"
                :key="mode.value"
                :value="mode.value"
                border
                class="option-card mode-option"
                :data-plantuml-mode="mode.value"
              >
                {{ mode.label }}
              </el-radio>
            </el-radio-group>
          </div>
        </div>
        <div v-if="appearance.plantumlMode === 'online'" class="setting-row">
          <div class="setting-row-meta">
            <div class="setting-row-title">渲染服务器地址</div>
            <p class="surface-card-desc">支持填入企业内网自建 PlantUML 服务地址，默认使用官方安全端点</p>
          </div>
          <div class="setting-row-control">
            <el-input
              data-plantuml-url
              class="plantuml-url-input font-mono"
              :model-value="appearance.plantumlServerUrl || DEFAULT_PLANTUML_SERVER_URL"
              placeholder="https://www.plantuml.com/plantuml"
              @change="onPlantumlServerUrlChange"
            />
          </div>
        </div>
      </section>

      <!-- Prompt Polish -->
      <section v-if="showWriting" class="surface-card surface-card--rows" aria-labelledby="appearance-polish-title">
        <header class="surface-card-head">
          <h2 id="appearance-polish-title" class="surface-card-title">提示词润色</h2>
          <p class="surface-card-desc">开启后可在输入框一键调用内置「提示词润色助手」优化指令表达</p>
        </header>
        <div class="setting-row">
          <div class="setting-row-meta">
            <div class="setting-row-title">启用提示词润色</div>
            <p class="surface-card-desc">未选模型时请先在下方或润色助手中配置模型</p>
          </div>
          <div class="setting-row-control">
            <el-switch
              :model-value="promptPolish.enabled"
              :disabled="promptPolishSaving || promptPolishLoading"
              aria-label="启用提示词润色"
              data-test="prompt-polish-toggle"
              @change="onPromptPolishToggle($event as boolean)"
            />
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-row-meta">
            <div class="setting-row-title">润色所用模型</div>
            <p class="surface-card-desc">从已启用的对话模型中选取；切换后即时同步</p>
          </div>
          <div class="setting-row-control">
            <el-select
              class="polish-assistant-select"
              :model-value="promptPolishModelValue"
              :loading="modelsStore.loading || promptPolishLoading"
              :disabled="promptPolishSaving"
              clearable
              placeholder="未选择模型"
              aria-label="选择提示词润色模型"
              data-test="prompt-polish-select"
              @change="onPromptPolishModelChange"
            >
              <el-option
                v-for="opt in usableModelOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>
          </div>
        </div>
      </section>
      <!-- Session Title Generation -->
      <section v-if="showWriting" class="surface-card surface-card--rows" aria-labelledby="appearance-session-title">
        <header class="surface-card-head">
          <h2 id="appearance-session-title" class="surface-card-title">会话标题助手</h2>
          <p class="surface-card-desc">选择模型后即自动开启：发送首条消息时由内置「会话标题助手」异步生成精简标题（32 字以内）</p>
        </header>
        <div class="setting-row">
          <div class="setting-row-meta">
            <div class="setting-row-title">标题生成模型</div>
            <p class="surface-card-desc">未选择模型即视为未开启，仅截取用户原始输入作为标题</p>
          </div>
          <div class="setting-row-control">
            <el-select
              class="polish-assistant-select"
              :model-value="sessionTitleModelValue"
              :loading="modelsStore.loading || sessionTitleLoading"
              :disabled="sessionTitleSaving"
              clearable
              placeholder="未选择模型（未开启）"
              aria-label="选择会话标题生成模型"
              data-test="session-title-select"
              @change="onSessionTitleModelChange"
            >
              <el-option
                v-for="opt in usableModelOptions"
                :key="opt.value"
                :label="opt.label"
                :value="opt.value"
              />
            </el-select>
          </div>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.appearance-settings {
  min-width: 0;
  flex: 1 1 auto;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--color-bg);
}

.surface-card--rows {
  padding: 0;
}

.surface-card--rows .surface-card-head {
  padding: 12px 16px;
  margin-bottom: 0;
  border-bottom: 1px solid var(--color-border);
}

.setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border);
}

.setting-row:last-child {
  border-bottom: none;
}

.setting-row-meta {
  flex: 1;
  min-width: 0;
}

.setting-row-title {
  font-size: var(--text-size-12);
  font-weight: 500;
  color: var(--color-text);
}

.setting-row-control {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.theme-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  width: 100%;
}

.theme-card {
  margin-right: 0;
  width: 100%;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.theme-card:not(.is-checked):hover,
.font-size-option:not(.is-checked):hover {
  border-color: var(--color-border-strong);
}

.theme-card :deep(.el-radio__input),
.font-size-option :deep(.el-radio__input) {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
}

.theme-card :deep(.el-radio__label),
.font-size-option :deep(.el-radio__label) {
  padding-left: 0;
}

.theme-card :deep(.el-radio__label) {
  width: 100%;
}

.theme-card.is-checked,
.font-size-option.is-checked {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 1px var(--color-primary) inset;
}

.theme-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.swatch-preview {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 6px;
  height: 40px;
  padding: 6px;
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
}

.swatch-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.swatch-glyph {
  padding: 0 4px;
  border-radius: 2px;
  font-size: var(--text-size-11);
  font-weight: 600;
}

.swatch-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.swatch-rule {
  display: block;
  width: 100%;
  height: 2px;
  border-radius: 1px;
  opacity: 0.85;
}

.theme-label {
  font-size: var(--text-size-11);
  font-weight: 500;
}

.font-size-row,
.mode-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.font-size-option,
.mode-option {
  margin-right: 0;
}

.font-size-option {
  justify-content: center;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}

.chat-max-width-input {
  width: 140px;
}

.plantuml-url-input {
  width: 280px;
}

.polish-assistant-select {
  width: 220px;
}

.mono-pill {
  padding: 2px 8px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius);
  background: var(--color-surface-muted);
  font-size: var(--text-size-11);
  color: var(--color-text);
}

@media (max-width: 720px) {
  .theme-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
