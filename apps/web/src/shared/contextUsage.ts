// Composer context usage derived strictly from authoritative backend values
// (Pi SDK AgentSession.getContextUsage / ACP usage_update). No message-anchor
// fallback or chars/4 estimation is performed: when no authoritative figure is
// available, percent stays undefined and the meter stays hidden.
export interface ContextUsage {
  used: number
  limit?: number
  // Percent is present only when both an authoritative used value and a valid
  // context window limit are available.
  percent?: number
  // True when the engine explicitly reports context usage as unknown
  // (e.g. right after /compact before the next LLM response).
  unknown?: boolean
}

export function computeContextUsage(
  limit: number | undefined,
  authoritativeUsed?: number | null,
): ContextUsage {
  const validLimit =
    limit !== undefined && Number.isFinite(limit) && limit > 0 ? limit : undefined

  // Explicit null from engine means context usage is currently unknown
  // (e.g. right after /compact before the next LLM response).
  if (authoritativeUsed === null) {
    return {
      used: 0,
      unknown: true,
      ...(validLimit !== undefined ? { limit: validLimit } : {}),
    }
  }

  if (
    typeof authoritativeUsed === 'number' &&
    Number.isFinite(authoritativeUsed) &&
    authoritativeUsed >= 0
  ) {
    const used = Math.round(authoritativeUsed)
    const usage: ContextUsage = { used, unknown: false }
    if (validLimit !== undefined) {
      usage.limit = validLimit
      usage.percent = Math.round((used / validLimit) * 100)
    }
    return usage
  }

  return {
    used: 0,
    unknown: false,
    ...(validLimit !== undefined ? { limit: validLimit } : {}),
  }
}
