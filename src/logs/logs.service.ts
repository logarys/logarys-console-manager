import { BadRequestException, Injectable } from "@nestjs/common";
import { Document, Sort } from "mongodb";
import { MongoService } from "../mongo/mongo.service.js";
import { QueryService } from "../query/query.service.js";
import { readerView } from "./reader-view.js";
import { LogDocument } from "./log-document.js";
import { after, compare, encodeCursor, parseCursor, Position } from "./log-cursor.js";
import { and, field, LogFilters, LogReader, Partition, planQuery, queryBudget } from "./log-query.js";
import { aggregateAnalytics, AnalyticsResult } from "./analytics.js";
import type { AnalyticsInput } from "./analytics-query.js";

interface SearchParams extends Omit<LogFilters, "filter"> {
  query?: string;
  limit: number;
  skip: number;
  cursor?: string;
}

interface Candidate extends Position {
  log: LogDocument;
}

function dateOf(...values: unknown[]): Date {
  for (const value of values) {
    if (typeof value !== "string" && !(value instanceof Date)) continue;
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date;
  }
  return new Date(0);
}

function flatten(doc: Document): LogDocument {
  const normalized = doc.payload?.normalizedLog ?? {};
  const context = normalized.context ?? {};
  return {
    _id: doc._id,
    pipelineId: doc.payload?.pipelineId,
    timestamp: dateOf(normalized.timestamp, doc.receivedAt, doc.createdAt),
    level: normalized.level ?? "INFO",
    source: normalized.source ?? doc.source,
    host: normalized.host,
    service: typeof context.service === "string" ? context.service : undefined,
    environment: typeof context.env === "string" ? context.env : undefined,
    errorType: context.extra?.errorType,
    errorCode: context.extra?.errorCode,
    message: normalized.message,
    normalizedMessage: normalized.message,
    context,
    raw: context.raw,
  };
}

@Injectable()
export class LogsService {
  constructor(
    private readonly mongo: MongoService,
    private readonly queryService: QueryService,
  ) {}

  async search(params: SearchParams, reader: LogReader): Promise<LogDocument[]> {
    return (await this.page(params, reader)).items;
  }

  analytics(input: AnalyticsInput, reader: LogReader): Promise<AnalyticsResult> {
    return aggregateAnalytics(this.mongo, this.queryService, input, reader);
  }

  async page(params: SearchParams, reader: LogReader) {
    const { skip, limit } = params;
    if (!Number.isSafeInteger(skip) || skip < 0 || skip > 1_000 || (skip && params.cursor !== undefined)) {
      throw new BadRequestException("Use skip between 0 and 1000 or a cursor, never both");
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1_000) {
      throw new BadRequestException("Invalid log limit");
    }
    const position = parseCursor(params.cursor);
    const deadline = Date.now() + 8_000;
    const parts = await planQuery(this.mongo, this.queryService, { ...params, filter: params.query }, reader, deadline);
    const count = skip + limit + 1;
    const best: Candidate[] = [];
    // Read the most promising partition first. A full window then bounds later index scans.
    // Keep at most one page plus the bounded offset, independent of the number of partitions.
    for (let i = 0; i < parts.length;) {
      const oldest = best.length === count ? best[count - 1].time : undefined;
      const batch = parts.slice(i, i + (i === 0 ? 1 : 4));
      i += batch.length;
      const results = await Promise.all(batch.map((part) =>
        this.read(part, count, position, oldest, deadline),
      ));
      for (const rows of results) {
        if (!rows.length) continue;
        best.push(...rows);
        best.sort(compare);
        if (best.length > count) best.length = count;
      }
    }
    const page = best.slice(skip, skip + limit);
    return {
      items: page.map((row) => reader.isAdmin ? row.log : readerView(row.log)),
      nextCursor: best.length === count ? encodeCursor(page[page.length - 1]) : null,
    };
  }

  private async read(
    part: Partition, count: number, position: Position | undefined, oldest: number | undefined, deadline: number,
  ): Promise<Candidate[]> {
    if (oldest !== undefined && part.maxTime !== undefined && part.maxTime < oldest) return [];
    const key = field("timestamp", part.rotated);
    const filter = and(part.filter, after(part, position), oldest === undefined ? {} : {
      [key]: { $gte: part.rotated ? new Date(oldest).toISOString() : new Date(oldest) },
    });
    const sort: Sort = part.rotated
      ? { [key]: -1, receivedAt: -1, _id: -1 }
      : { timestamp: -1, _id: -1 };
    const documents = await this.mongo.collection(part.name)
      .find(filter, queryBudget(deadline))
      .sort(sort)
      .limit(count)
      .toArray();
    return documents.map((doc) => {
      const log = part.rotated ? flatten(doc) : doc as unknown as LogDocument;
      return {
        log, id: doc._id, name: part.name, time: dateOf(log.timestamp).getTime(),
        received: part.rotated ? dateOf(doc.receivedAt).getTime() : 0,
      };
    });
  }

  humanize(log: LogDocument): string {
    const source = log.source ? ` from ${log.source}` : "";
    const host = log.host ? ` on ${log.host}` : "";
    return `[${log.level}]${source}${host}: ${log.message}`;
  }
}
