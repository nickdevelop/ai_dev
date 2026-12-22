import { Cron } from "croner";

function matchYear(year: number, spec: string): boolean {
  const s = spec.trim();
  if (!s || s === "*" || s === "?") return true;
  for (const part of s.split(",")) {
    const p = part.trim();
    if (p.includes("-")) {
      const [startStr, endStr] = p.split("-");
      const start = Number(startStr);
      const end = Number(endStr);
      if (Number.isInteger(start) && Number.isInteger(end) && year >= start && year <= end) {
        return true;
      }
    } else if (Number(p) === year) {
      return true;
    }
  }
  return false;
}

/**
 * Computes the next execution Date for a 5-field, 6-field (with seconds),
 * or 7-field (with trailing year spec) cron expression using `croner`.
 */
export function computeNextCronDate(cronExpr: string, fromDate = new Date()): Date | null {
  const trimmed = cronExpr.trim();
  if (!trimmed) return null;

  const fields = trimmed.split(/\s+/);
  let baseExpr = trimmed;
  let yearSpec = "*";
  if (fields.length === 7) {
    baseExpr = fields.slice(0, 6).join(" ");
    yearSpec = fields[6]!;
  }

  try {
    const job = new Cron(baseExpr, { paused: true });
    let cursor = fromDate;
    for (let i = 0; i < 200; i++) {
      const next = job.nextRun(cursor);
      if (!next) return null;
      if (matchYear(next.getFullYear(), yearSpec)) {
        return next;
      }
      cursor = new Date(next.getTime() + 1000);
    }
    return null;
  } catch {
    return null;
  }
}

export function validateCronExpr(cronExpr: string): boolean {
  return computeNextCronDate(cronExpr) !== null;
}

export function computeTaskNextRunAt(input: {
  scheduleType: string;
  scheduledAt?: string;
  cronExpr?: string;
  scheduleEnabled: boolean;
  status: string;
}): string {
  if (!input.scheduleEnabled || input.status !== "active") return "";
  if (input.scheduleType === "once") {
    const ts = Date.parse(input.scheduledAt ?? "");
    if (!Number.isFinite(ts) || ts <= Date.now()) return "";
    return new Date(ts).toISOString();
  }
  if (input.scheduleType === "cron" && input.cronExpr) {
    const next = computeNextCronDate(input.cronExpr);
    return next ? next.toISOString() : "";
  }
  return "";
}
