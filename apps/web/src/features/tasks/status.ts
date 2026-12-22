// Task status, schedule, trigger and duration helpers for UI display
import type { RunStatus, ScheduleType, TaskRun, TaskType } from '../../api/tasks'
import { formatListTime } from '../../shared/format'

export function getTaskTypeLabel(type: TaskType): string {
  switch (type) {
    case 'flow':
      return '流程任务'
    case 'standard':
    default:
      return '普通任务'
  }
}

export function getScheduleTypeLabel(type: ScheduleType): string {
  switch (type) {
    case 'once':
      return '定时单次'
    case 'cron':
      return 'Cron 周期'
    case 'manual':
    default:
      return '手动执行'
  }
}

export function getTriggerTypeLabel(type?: string): string {
  switch (type) {
    case 'cron':
      return '周期触发'
    case 'once':
      return '定时触发'
    case 'manual':
    default:
      return '手动触发'
  }
}

// The el-tag palette is the platform's only status vocabulary (§1.3): running
// reads as `primary`, a finished run as `success` / `danger`, an idle one as
// `info`.
export function getRunStatusTagType(
  status?: RunStatus | string,
): 'primary' | 'success' | 'danger' | 'info' {
  switch (status) {
    case 'running':
      return 'primary'
    case 'success':
      return 'success'
    case 'failed':
      return 'danger'
    default:
      return 'info'
  }
}

export function getRunStatusLabel(status?: RunStatus | string): string {
  switch (status) {
    case 'running':
      return '运行中'
    case 'success':
      return '成功'
    case 'failed':
      return '失败'
    default:
      return '未执行'
  }
}

export function formatRunDuration(run: Pick<TaskRun, 'triggeredAt' | 'finishedAt' | 'status'>): string {
  if (!run.finishedAt) {
    if (run.status !== 'running') return '—'
    const start = new Date(run.triggeredAt).getTime()
    if (Number.isNaN(start)) return '运行中'
    const sec = Math.max(0, Math.round((Date.now() - start) / 1000))
    return formatSeconds(sec)
  }
  const start = new Date(run.triggeredAt).getTime()
  const end = new Date(run.finishedAt).getTime()
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return '—'
  return formatSeconds(Math.round((end - start) / 1000))
}

function formatSeconds(sec: number): string {
  if (sec < 60) return `${sec}s`
  const min = Math.floor(sec / 60)
  const rem = sec % 60
  if (min < 60) return `${min}m ${rem}s`
  const hr = Math.floor(min / 60)
  const remMin = min % 60
  return `${hr}h ${remMin}m`
}

// The one list-time writing shared with every other table column (§1.1).
export function formatDateTime(dateStr?: string): string {
  return formatListTime(dateStr)
}
