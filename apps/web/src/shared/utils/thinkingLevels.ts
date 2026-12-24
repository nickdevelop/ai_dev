import type { ModelDto, ModelThinkingLevel, ThinkingLevelMap } from '../../api/models'

export const EXTENDED_THINKING_LEVELS: readonly ModelThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const

const LEVEL_LABELS: Record<string, string> = {
  off: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
}

export function formatThinkingLevelLabel(level: string): string {
  return LEVEL_LABELS[level.toLowerCase()] ?? level
}

/**
 * Mirrors @earendil-works/pi-ai's getSupportedThinkingLevels(model),
 * returning [] when reasoning is false so the thinking control hides.
 */
export function getSelectableThinkingLevels(
  model: Pick<ModelDto, 'reasoning' | 'thinkingLevelMap'> | null | undefined,
): ModelThinkingLevel[] {
  if (!model?.reasoning) return []
  const map: ThinkingLevelMap | undefined = model.thinkingLevelMap
  return EXTENDED_THINKING_LEVELS.filter((level) => {
    const mapped = map?.[level]
    if (mapped === null) return false
    if (level === 'xhigh' || level === 'max') return mapped !== undefined
    return true
  })
}

/**
 * Mirrors @earendil-works/pi-ai's clampThinkingLevel(model, level) for a given option list.
 */
export function clampToOptions(options: string[], preferred?: string | null): string {
  if (options.length === 0) return ''
  const target = (preferred ?? '').trim()
  if (target && options.includes(target)) return target

  const requestedIndex = EXTENDED_THINKING_LEVELS.indexOf(target as ModelThinkingLevel)
  if (requestedIndex !== -1) {
    for (let i = requestedIndex; i < EXTENDED_THINKING_LEVELS.length; i++) {
      if (options.includes(EXTENDED_THINKING_LEVELS[i])) return EXTENDED_THINKING_LEVELS[i]
    }
    for (let i = requestedIndex - 1; i >= 0; i--) {
      if (options.includes(EXTENDED_THINKING_LEVELS[i])) return EXTENDED_THINKING_LEVELS[i]
    }
  }
  return options[0]
}
