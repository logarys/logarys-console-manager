import { UnprocessableEntityException } from "@nestjs/common";
import type { Document } from "mongodb";
import type { MongoService } from "../mongo/mongo.service.js";
import type { QueryService } from "../query/query.service.js";
import { AnalyticsInput, analyticsRange, MAX_BUCKETS, MAX_LEVELS } from "./analytics-query.js";
import { field, LogReader, Partition, planQuery, queryBudget } from "./log-query.js";
import { visibleText } from "./reader-view.js";

const MAX_GROUPS = 10_000;
const MAX_CELLS = MAX_BUCKETS * MAX_LEVELS;

interface PartitionCounts {
  histogram: { _id: { index: number; level: string | null }; count: number }[];
  groups: { _id: string | null; count: number }[];
}

export interface AnalyticsResult {
  total: number;
  histogram: { index: number; level: string; count: number }[];
  groups: { label: string | null; count: number }[];
  otherCount: number;
}

// Bound both the number and size of keys in the single BSON document returned by $facet.
function labelExpression(name: string, rotated: boolean, maxBytes: number): Document {
  const path = "$" + field(name, rotated);
  const input = rotated && name === "source" ? { $ifNull: [path, "$source"] } : path;
  return {
    $let: {
      vars: { value: { $convert: { input, to: "string", onNull: null, onError: "[redacted]" } } },
      in: { $cond: [
        { $lte: [{ $strLenBytes: { $ifNull: ["$$value", ""] } }, maxBytes] },
        "$$value", "[redacted]",
      ] },
    },
  };
}

function aggregation(part: Partition, groupBy: string, range: ReturnType<typeof analyticsRange>): Document[] {
  const { from, to, intervalMs } = range;
  const timestamp = "$" + field("timestamp", part.rotated);
  return [
    { $match: part.filter },
    { $project: {
      _id: 0,
      time: { $convert: { input: timestamp, to: "date", onError: null, onNull: null } },
      level: labelExpression("level", part.rotated, 128),
      ...(groupBy === "level" ? {} : { label: labelExpression(groupBy, part.rotated, 512) }),
    } },
    // Keep malformed legacy dates out of both charts. Anchor buckets to the exact rolling start.
    { $match: { time: { $gte: from, $lt: to } } },
    { $facet: {
      histogram: [
        { $group: {
          _id: { index: { $floor: { $divide: [{ $subtract: ["$time", from] }, intervalMs] } }, level: "$level" },
          count: { $sum: 1 },
        } },
        { $limit: MAX_CELLS + 1 },
      ],
      groups: [
        { $group: { _id: groupBy === "level" ? "$level" : "$label", count: { $sum: 1 } } },
        { $limit: MAX_GROUPS + 1 },
      ],
    } },
  ];
}

function levelName(raw: string | null): string {
  const value = visibleText(raw)?.trim();
  return value === "[redacted]" ? value : value?.toUpperCase() || "INFO";
}

function tooManyGroups(): never {
  throw new UnprocessableEntityException("Too many analytics groups. Narrow the date range or filters.");
}

export async function aggregateAnalytics(
  mongo: MongoService, query: QueryService, input: AnalyticsInput, reader: LogReader,
): Promise<AnalyticsResult> {
  const deadline = Date.now() + 8_000;
  const range = analyticsRange(input);
  const { from, to, text, filter, level, pipelineId, groupBy } = input;
  const parts = await planQuery(mongo, query, { from, to, text, filter, level, pipelineId }, reader, deadline);
  const series = new Map<string, Map<number, number>>();
  const totals = new Map<string | null, number>();
  let total = 0;
  for (let i = 0; i < parts.length; i += 4) {
    const batch = await Promise.all(parts.slice(i, i + 4).map((part) =>
      mongo.collection(part.name).aggregate<PartitionCounts>(aggregation(part, groupBy, range), {
        ...queryBudget(deadline), allowDiskUse: false,
      }).toArray(),
    ));
    for (const rows of batch) {
      for (const { histogram, groups } of rows) {
        if (histogram.length > MAX_CELLS || groups.length > MAX_GROUPS) tooManyGroups();
        for (const { _id, count } of histogram) {
          const name = levelName(_id.level);
          const buckets = series.get(name) ?? new Map<number, number>();
          buckets.set(_id.index, (buckets.get(_id.index) ?? 0) + count);
          series.set(name, buckets);
          if (series.size > MAX_LEVELS) tooManyGroups();
          total += count;
        }
        for (const { _id, count } of groups) {
          const key = groupBy === "level" ? levelName(_id) : visibleText(_id) ?? null;
          totals.set(key, (totals.get(key) ?? 0) + count);
          if (totals.size > MAX_GROUPS) tooManyGroups();
        }
      }
    }
  }
  const histogram = Array.from(series).flatMap(([level, buckets]) =>
    Array.from(buckets, ([index, count]) => ({ index, level, count })),
  ).sort((a, b) => a.index - b.index || a.level.localeCompare(b.level));
  // Rank only after merging partitions and redacted labels, or a global top group could disappear.
  const groups = Array.from(totals, ([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || String(a.label).localeCompare(String(b.label)))
    .slice(0, 10);
  return { total, histogram, groups, otherCount: total - groups.reduce((sum, group) => sum + group.count, 0) };
}
