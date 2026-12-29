<script setup lang="ts">
import { computed } from 'vue'
import { formatTokens } from '../../../shared/format'
import type { SessionTokenStats } from '../../../api/sessions'
import type { ContextUsage } from '../../../shared/contextUsage'

const props = defineProps<{
  usage?: ContextUsage
  sessionStats?: SessionTokenStats
  contextDetail?: string
}>()

const visible = computed(() => {
  if (!props.usage) return false
  if (props.usage.unknown && props.usage.limit !== undefined) return true
  return props.usage.percent !== undefined
})

const rawPercent = computed(() => props.usage?.percent ?? 0)
const clampedPercent = computed(() => Math.max(0, Math.min(100, rawPercent.value)))
const isUnknown = computed(() => Boolean(props.usage?.unknown))

const isWarning = computed(() => !isUnknown.value && rawPercent.value >= 80 && rawPercent.value < 95)
const isDanger = computed(() => !isUnknown.value && rawPercent.value >= 95)

// SVG 240-degree arc parameters (from 150° to 390°)
const size = 16
const strokeWidth = 2
const radius = (size - strokeWidth) / 2
const cx = size / 2
const cy = size / 2

const startAngle = 150
const endAngle = 390
const arcDegrees = endAngle - startAngle
const circumference = radius * ((arcDegrees * Math.PI) / 180)

const startRad = (startAngle * Math.PI) / 180
const endRad = (endAngle * Math.PI) / 180
const x1 = cx + radius * Math.cos(startRad)
const y1 = cy + radius * Math.sin(startRad)
const x2 = cx + radius * Math.cos(endRad)
const y2 = cy + radius * Math.sin(endRad)

const pathData = `M ${x1} ${y1} A ${radius} ${radius} 0 1 1 ${x2} ${y2}`

const strokeDashoffset = computed(() => {
  if (isUnknown.value) return circumference
  const fillLength = (clampedPercent.value / 100) * circumference
  return Math.max(0, circumference - fillLength)
})

const contextRatioText = computed(() => {
  if (!props.usage) return ''
  const u = props.usage
  if (u.unknown) {
    return u.limit !== undefined ? `-- / ${formatTokens(u.limit)}` : '--'
  }
  const usedText = formatTokens(u.used)
  if (u.limit !== undefined) {
    return `${usedText} / ${formatTokens(u.limit)}`
  }
  return usedText
})

const percentLabel = computed(() => {
  if (!props.usage || props.usage.unknown || props.usage.percent === undefined) return '--'
  return `${props.usage.percent}%`
})

const hasSessionBreakdown = computed(() => {
  const s = props.sessionStats
  if (!s) return false
  return s.input > 0 || s.output > 0 || (s.cacheRead ?? 0) > 0 || (s.cacheWrite ?? 0) > 0 || (s.reasoning ?? 0) > 0
})

const formattedCost = computed(() => {
  const cost = props.sessionStats?.cost
  if (typeof cost === 'number' && Number.isFinite(cost) && cost > 0) {
    return `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`
  }
  if (cost && typeof cost === 'object' && Number.isFinite(cost.amount) && cost.amount > 0) {
    const symbol = cost.currency === 'USD' ? '$' : `${cost.currency} `
    return `${symbol}${cost.amount < 0.01 ? cost.amount.toFixed(4) : cost.amount.toFixed(2)}`
  }
  return ''
})

const ariaLabel = computed(() => {
  if (isUnknown.value) return '上下文使用率待更新'
  return `上下文使用率 ${percentLabel.value}`
})
</script>

<template>
  <el-popover
    v-if="visible"
    placement="top"
    :width="236"
    trigger="hover"
    :show-after="150"
    :hide-after="80"
    popper-class="context-usage-popover"
  >
    <template #reference>
      <div
        class="context-meter inline-flex items-center justify-center w-[28px] h-[28px] rounded-[6px] border transition-colors select-none text-xs leading-none cursor-default"
        :class="[
          isDanger
            ? 'danger bg-[var(--color-danger-soft,#fee2e2)] border-[var(--color-danger-border,#fca5a5)] text-[var(--color-danger,#b91c1c)]'
            : isWarning
            ? 'warning bg-[var(--color-warning-soft,#fffbeb)] border-[var(--color-warning-border,#fcd34d)] text-[var(--color-warning,#92400e)]'
            : 'bg-platform-surface-muted border-platform-border text-platform-text-muted',
        ]"
        role="progressbar"
        :aria-valuenow="isUnknown ? undefined : clampedPercent"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-label="ariaLabel"
        data-test="context-usage"
      >
        <div class="meter-gauge shrink-0" aria-hidden="true">
          <svg :width="size" :height="size" :viewBox="`0 0 ${size} ${size}`">
            <path
              class="meter-bg stroke-[var(--color-border)]"
              :d="pathData"
              fill="none"
              :stroke-width="strokeWidth"
              stroke-linecap="round"
            />
            <path
              class="meter-fill transition-all duration-300 ease-out"
              :class="[
                isUnknown
                  ? 'stroke-[var(--color-text-muted)]'
                  : isDanger
                  ? 'stroke-[var(--color-danger)]'
                  : isWarning
                  ? 'stroke-[var(--color-warning)]'
                  : 'stroke-[var(--color-primary)]',
              ]"
              :d="pathData"
              fill="none"
              :stroke-width="strokeWidth"
              stroke-linecap="round"
              :stroke-dasharray="circumference"
              :stroke-dashoffset="strokeDashoffset"
            />
          </svg>
        </div>
      </div>
    </template>

    <div class="usage-panel text-xs leading-relaxed">
      <!-- Top: Context Window Ratio -->
      <div class="usage-section">
        <div class="flex items-center justify-between gap-2 mb-1">
          <span class="font-medium text-[var(--color-text)]">上下文占用</span>
          <span
            class="font-semibold tabular-nums"
            :class="[
              isDanger
                ? 'text-[var(--color-danger)]'
                : isWarning
                ? 'text-[var(--color-warning)]'
                : 'text-[var(--color-text)]',
            ]"
          >
            {{ percentLabel }}
          </span>
        </div>
        <div class="flex items-center justify-between text-[var(--color-text-muted)] tabular-nums">
          <span>{{ contextRatioText }}</span>
          <span v-if="isUnknown">压缩后待下轮更新</span>
        </div>
        <div class="mt-1.5 h-1.5 w-full rounded-full bg-[var(--color-surface-muted)] overflow-hidden">
          <div
            class="h-full rounded-full transition-all duration-300"
            :class="[
              isUnknown
                ? 'bg-[var(--color-border)]'
                : isDanger
                ? 'bg-[var(--color-danger)]'
                : isWarning
                ? 'bg-[var(--color-warning)]'
                : 'bg-[var(--color-primary)]',
            ]"
            :style="{ width: isUnknown ? '0%' : `${clampedPercent}%` }"
          />
        </div>
      </div>

      <!-- Divider -->
      <div class="my-2 border-t border-[var(--color-border)]" />

      <!-- Bottom: Session Token Usage -->
      <div class="usage-section">
        <div class="flex items-center justify-between mb-1">
          <span class="font-medium text-[var(--color-text)]">会话累计 Token</span>
          <span v-if="hasSessionBreakdown && sessionStats" class="tabular-nums text-[var(--color-text)]">
            {{ formatTokens(sessionStats.total) }}
          </span>
        </div>

        <template v-if="hasSessionBreakdown && sessionStats">
          <div class="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[var(--color-text-muted)] tabular-nums">
            <div class="flex items-center justify-between">
              <span>输入</span>
              <span>{{ formatTokens(sessionStats.input) }}</span>
            </div>
            <div class="flex items-center justify-between">
              <span>输出</span>
              <span>{{ formatTokens(sessionStats.output) }}</span>
            </div>
            <div v-if="(sessionStats.cacheRead ?? 0) > 0" class="flex items-center justify-between">
              <span>缓存读</span>
              <span>{{ formatTokens(sessionStats.cacheRead ?? 0) }}</span>
            </div>
            <div v-if="(sessionStats.cacheWrite ?? 0) > 0" class="flex items-center justify-between">
              <span>缓存写</span>
              <span>{{ formatTokens(sessionStats.cacheWrite ?? 0) }}</span>
            </div>
            <div v-if="(sessionStats.reasoning ?? 0) > 0" class="flex items-center justify-between">
              <span>推理</span>
              <span>{{ formatTokens(sessionStats.reasoning ?? 0) }}</span>
            </div>
          </div>
        </template>
        <div v-else class="text-[var(--color-text-muted)]">
          暂无累计明细
        </div>

        <div
          v-if="formattedCost"
          class="mt-1.5 pt-1.5 border-t border-[var(--color-border)] flex items-center justify-between text-[var(--color-text-muted)] tabular-nums"
        >
          <span>累计费用</span>
          <span class="text-[var(--color-text)]">{{ formattedCost }}</span>
        </div>
      </div>
    </div>
  </el-popover>
</template>

<style scoped>
.context-meter {
  box-sizing: border-box;
  width: 28px;
  height: 28px;
}
</style>
