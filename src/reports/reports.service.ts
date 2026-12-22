import { BadRequestException, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { field, LogFilters, LogReader, planQuery, queryBudget } from "../logs/log-query.js";
import { visibleText } from "../logs/reader-view.js";
import { MongoService } from "../mongo/mongo.service.js";
import { QueryService } from "../query/query.service.js";

export interface ReportParams extends LogFilters {
  groupBy?: "day" | "hour";
}

type Dimension = "errorType" | "host" | "source" | "date";
const MAX_GROUPS = 10_000;

function groupKey(dimension: Dimension, rotated: boolean, groupBy?: string) {
  if (dimension !== "date") {
    const path = "$" + field(dimension, rotated);
    return dimension === "source" && rotated ? { $ifNull: [path, "$source"] } : path;
  }
  const timestamp = "$" + field("timestamp", rotated);
  const fallback = { $ifNull: ["$receivedAt", "$createdAt"] };
  return {
    $dateToString: {
      format: groupBy === "day" ? "%Y-%m-%d" : "%Y-%m-%dT%H:00:00Z",
      date: { $convert: { input: timestamp, to: "date", onError: fallback, onNull: fallback } },
      timezone: "UTC",
    },
  };
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly mongo: MongoService,
    private readonly queryService: QueryService,
  ) {}

  errorsByType(params: ReportParams, reader: LogReader) {
    return this.count(params, reader, "errorType");
  }

  errorsByHost(params: ReportParams, reader: LogReader) {
    return this.count(params, reader, "host");
  }

  errorsBySource(params: ReportParams, reader: LogReader) {
    return this.count(params, reader, "source");
  }

  errorsProgression(params: ReportParams, reader: LogReader) {
    if (params.groupBy !== undefined && params.groupBy !== "hour" && params.groupBy !== "day") {
      throw new BadRequestException("Expected groupBy=day or groupBy=hour");
    }
    return this.count(params, reader, "date");
  }

  private async count(params: ReportParams, reader: LogReader, dimension: Dimension) {
    const deadline = Date.now() + 8_000;
    const parts = await planQuery(this.mongo, this.queryService, params, reader, deadline, true);
    const counts = new Map<string | null, number>();
    for (let i = 0; i < parts.length; i += 4) {
      const groups = await Promise.all(parts.slice(i, i + 4).map((part) =>
        this.mongo.collection(part.name).aggregate([
          { $match: part.filter },
          { $group: { _id: groupKey(dimension, part.rotated, params.groupBy), count: { $sum: 1 } } },
          { $limit: MAX_GROUPS + 1 },
        ], { ...queryBudget(deadline), allowDiskUse: false }).toArray(),
      ));
      for (const rows of groups) {
        for (const row of rows) {
          const key = row._id == null ? null : reader.isAdmin ? String(row._id) : visibleText(row._id) ?? null;
          counts.set(key, (counts.get(key) ?? 0) + row.count);
          if (counts.size > MAX_GROUPS || rows.length > MAX_GROUPS) {
            throw new UnprocessableEntityException("Too many report groups. Narrow the date range.");
          }
        }
      }
    }
    const entries = Array.from(counts);
    if (dimension === "date") {
      return entries.sort(([a], [b]) => String(a).localeCompare(String(b)))
        .map(([date, count]) => ({ date, count }));
    }
    return entries.sort(([a, x], [b, y]) => y - x || String(a).localeCompare(String(b)))
      .map(([value, count]) => ({ value, count }));
  }
}
