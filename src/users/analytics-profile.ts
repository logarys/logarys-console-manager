import { BadRequestException } from "@nestjs/common";
import {
  analyticsDate, type AnalyticsOptions, MAX_BUCKETS, MAX_DAYS, MAX_LEVELS, validateAnalyticsOptions,
} from "../logs/analytics-query.js";

const DURATIONS = {
  "1h": 60, "6h": 360, "24h": 1440, "7d": 7 * 1440, "30d": 30 * 1440, "90d": 90 * 1440,
};

interface AnalyticsSettings extends Required<AnalyticsOptions> {
  period: keyof typeof DURATIONS | "custom";
  from?: string;
  to?: string;
  hiddenLevels: string[];
  selectedGroups?: string[];
}

export interface ProfileInput {
  name: string;
  settings: AnalyticsSettings;
}

export interface AnalyticsProfile extends ProfileInput {
  id: string;
}

function checkKeys(value: unknown, keys: string[]): void {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    throw new BadRequestException("Invalid analytics profile");
  }
}

function durationMinutes({ period, from, to }: AnalyticsSettings): number {
  if (period === "custom") {
    if (!from || !to) throw new BadRequestException("Missing custom date range");
    const duration = analyticsDate(to, "to").getTime() - analyticsDate(from, "from").getTime();
    if (duration <= 0 || duration > MAX_DAYS * 86_400_000) {
      throw new BadRequestException("Invalid custom date range");
    }
    return duration / 60_000;
  }
  if (typeof period !== "string" || !Object.hasOwn(DURATIONS, period) || from !== undefined || to !== undefined) {
    throw new BadRequestException("Invalid rolling period");
  }
  return DURATIONS[period];
}

export function validateProfile(input: ProfileInput): ProfileInput {
  checkKeys(input, ["name", "settings"]);
  const { name, settings } = input;
  if (typeof name !== "string" || !name.trim() || name.trim().length > 80 || /[\x00-\x1f\x7f]/.test(name)) {
    throw new BadRequestException("Profile name must contain 1 to 80 characters");
  }
  checkKeys(settings, [
    "period", "from", "to", "intervalMinutes", "groupBy", "text", "pipelineId", "level", "filter",
    "hiddenLevels", "selectedGroups",
  ]);
  const { intervalMinutes, groupBy, text, pipelineId, level, filter, hiddenLevels } = settings;
  if ([text, pipelineId, level, filter].some(value => typeof value !== "string")) {
    throw new BadRequestException("Missing analytics filters");
  }
  // An automatic interval is resolved for each run, never frozen in a saved profile.
  validateAnalyticsOptions({
    intervalMinutes: intervalMinutes === 0 ? 1440 : intervalMinutes, groupBy, text, pipelineId, level, filter,
  });
  const duration = durationMinutes(settings);
  if (intervalMinutes !== 0 && duration > MAX_BUCKETS * intervalMinutes) {
    throw new BadRequestException("Too many histogram buckets");
  }
  if (!Array.isArray(hiddenLevels) || hiddenLevels.length > MAX_LEVELS ||
      hiddenLevels.some(item => typeof item !== "string" || !item.trim() || item.length > 128) ||
      new Set(hiddenLevels).size !== hiddenLevels.length) {
    throw new BadRequestException("Invalid hidden levels");
  }
  const { selectedGroups } = settings;
  if (selectedGroups !== undefined && (
    !Array.isArray(selectedGroups) || selectedGroups.length > 11 ||
    selectedGroups.some(key => typeof key !== "string" || key.length > 520 ||
      (key !== "missing" && key !== "others" && !key.startsWith("value:"))) ||
    new Set(selectedGroups).size !== selectedGroups.length
  )) {
    throw new BadRequestException("Invalid selected groups");
  }
  return { name: name.trim(), settings };
}
