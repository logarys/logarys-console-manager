import { BadRequestException } from "@nestjs/common";
import { validateText } from "./log-query.js";
import { SENSITIVE_TEXT } from "./reader-view.js";

export const ANALYTICS_GROUPS = [
  "level", "source", "service", "environment", "host", "pipelineId", "errorType", "errorCode",
] as const;
export const ANALYTICS_INTERVALS = [1, 5, 15, 30, 60, 180, 360, 720, 1440] as const;
export const MAX_DAYS = 90;
export const MAX_BUCKETS = 180;
export const MAX_LEVELS = 64;

export interface AnalyticsOptions {
  groupBy: string;
  intervalMinutes: number;
  pipelineId?: string;
  level?: string;
  text?: string;
  filter?: string;
}

export interface AnalyticsInput extends AnalyticsOptions {
  from: string;
  to: string;
}

export function validateAnalyticsOptions(input: AnalyticsOptions): void {
  if (!input || !ANALYTICS_GROUPS.some((key) => key === input.groupBy)) {
    throw new BadRequestException("Invalid groupBy");
  }
  if (!ANALYTICS_INTERVALS.some((minutes) => minutes === input.intervalMinutes)) {
    throw new BadRequestException("Invalid intervalMinutes");
  }
  validateText(input.pipelineId, "pipelineId", 128);
  validateText(input.level, "level", 128);
  validateText(input.filter, "filter");
  validateText(input.text, "text");
  if (input.level && SENSITIVE_TEXT.test(input.level)) throw new BadRequestException("Invalid level");
}

export function analyticsDate(value: string, name: string): Date {
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (typeof value !== "string" || !iso.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value.slice(0, 10)).toISOString().slice(0, 10) !== value.slice(0, 10)) {
    throw new BadRequestException(`Invalid ${name}`);
  }
  return new Date(value);
}

export function analyticsRange(input: AnalyticsInput) {
  validateAnalyticsOptions(input);
  const from = analyticsDate(input.from, "from");
  const to = analyticsDate(input.to, "to");
  const span = to.getTime() - from.getTime();
  const intervalMs = input.intervalMinutes * 60_000;
  if (span <= 0 || span > MAX_DAYS * 86_400_000 || span > MAX_BUCKETS * intervalMs) {
    throw new BadRequestException(`Expected a positive range of at most ${MAX_DAYS} days and ${MAX_BUCKETS} buckets`);
  }
  return { from, to, intervalMs };
}
