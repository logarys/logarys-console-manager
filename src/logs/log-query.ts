import { BadRequestException, GatewayTimeoutException, UnauthorizedException } from "@nestjs/common";
import type { Document } from "mongodb";
import { readerFields, SENSITIVE_TEXT } from "./reader-view.js";
import type { MongoService } from "../mongo/mongo.service.js";
import type { QueryService } from "../query/query.service.js";

export interface LogReader {
  isAdmin: boolean;
  pipelineIds?: readonly string[];
  // A restricted client can query all granted pipelines without probing hidden fields.
  restrictSearchFields?: boolean;
}

export interface LogFilters {
  filter?: string;
  language?: string;
  pipelineId?: string;
  from?: string;
  to?: string;
  level?: string;
  text?: string;
}

export interface Partition {
  name: string;
  rotated: boolean;
  filter: Document;
  maxTime?: number;
}

const REGISTRY = "logarys_storage_collections";
const PERIOD = /_\d{4}_(?:W\d{2}|\d{2}(?:_\d{2}(?:_\d{2})?)?)$/;
const NESTED = "payload.normalizedLog.";
const ROTATED_FIELDS: ReadonlyMap<string, string> = new Map([
  ["pipelineId", "payload.pipelineId"],
  ["timestamp", NESTED + "timestamp"],
  ["level", NESTED + "level"],
  ["message", NESTED + "message"],
  ["normalizedMessage", NESTED + "message"],
  ["source", NESTED + "source"],
  ["host", NESTED + "host"],
  ["service", NESTED + "context.service"],
  ["environment", NESTED + "context.env"],
  ["raw", NESTED + "context.raw"],
  ["errorType", NESTED + "context.extra.errorType"],
  ["errorCode", NESTED + "context.extra.errorCode"],
  ["traceId", NESTED + "context.extra.traceId"],
  ["requestId", NESTED + "context.extra.requestId"],
]);

export function field(name: string, rotated: boolean): string {
  if (!rotated) return name;
  return name.startsWith("context.") ? NESTED + name : ROTATED_FIELDS.get(name) ?? name;
}

export function remaining(deadline: number): number {
  const ms = deadline - Date.now();
  if (ms <= 0) throw new GatewayTimeoutException("Log query timed out. Narrow the date range.");
  return ms;
}

// Apply the same deadline to server execution, selection and cursor reads.
export function queryBudget(deadline: number) {
  const maxTimeMS = remaining(deadline);
  return { maxTimeMS, signal: AbortSignal.timeout(maxTimeMS) };
}

export function and(...filters: Document[]): Document {
  const active = filters.filter((f) => Object.keys(f).length);
  return active.length > 1 ? { $and: active } : active[0] ?? {};
}

export function validateText(value: unknown, name: string, maxLength = 4096): void {
  if (value !== undefined && (typeof value !== "string" || value.length > maxLength)) {
    throw new BadRequestException(`Invalid ${name}`);
  }
}

function toDate(value: string | undefined, name: string): Date | undefined {
  if (value === undefined) return;
  validateText(value, name, 64);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new BadRequestException(`Invalid ${name}`);
  return date;
}

function literal(value: string, exact = false): RegExp {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(exact ? `^${escaped}$` : escaped, "i");
}

// Translate the adapter output only, leaving the server-supplied ACL outside the user's expression.
function remap(value: unknown, rotated: boolean, selector?: string): unknown {
  if (value instanceof Date && rotated && selector === "timestamp") return value.toISOString();
  if (typeof value === "string" && selector === "level") return literal(value, true);
  if (Array.isArray(value)) return value.map((v) => remap(v, rotated, selector));
  if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const entries = Object.entries(value).map(([key, child]) => {
    if (selector === "level" && key === "$ne" && typeof child === "string") {
      return ["$nin", [literal(child, true)]];
    }
    if (key.startsWith("$")) return [key, remap(child, rotated, selector)];
    return [field(key, rotated), remap(child, rotated, key)];
  });
  return Object.fromEntries(entries);
}

function buildFilter(
  params: LogFilters, reader: LogReader, converted: Document, rotated: boolean,
  from?: Date, to?: Date, errorsOnly = false,
): Document {
  const filters = [remap(converted, rotated) as Document];
  const pipeline = field("pipelineId", rotated);
  const allowRaw = reader.isAdmin && !reader.restrictSearchFields;
  if (!reader.isAdmin) {
    filters.push({ [pipeline]: { $in: reader.pipelineIds ?? [], $not: { $type: "array" } } });
  }
  if (!allowRaw) {
    for (const name of readerFields(converted)) {
      if (name !== "timestamp") filters.push({ [field(name, rotated)]: { $not: SENSITIVE_TEXT } });
    }
  }
  if (params.pipelineId) filters.push({ [pipeline]: params.pipelineId });
  if (params.level) filters.push({ [field("level", rotated)]: literal(params.level, true) });
  if (errorsOnly) filters.push({ [field("level", rotated)]: /^(error|critical)$/i });
  if (from || to) {
    const dates: Document = {};
    if (from) dates.$gte = rotated ? from.toISOString() : from;
    if (to) dates.$lt = rotated ? to.toISOString() : to;
    filters.push({ [field("timestamp", rotated)]: dates });
  }
  if (params.text) {
    const regex = literal(params.text);
    const paths = rotated
      ? ["message", "source", "level", "host", "service", "environment", "raw"]
      : ["message", "normalizedMessage", "source", "service", "host", "errorType", "errorCode"];
    const terms = paths.filter((path) => allowRaw || path !== "raw").map((path) => ({
      [field(path, rotated)]: allowRaw ? regex : { $regex: regex, $not: SENSITIVE_TEXT },
    }));
    if (rotated && allowRaw) terms.push({ source: regex });
    filters.push({ $or: terms });
  }
  return and(...filters);
}

export async function planQuery(
  mongo: MongoService,
  queryService: QueryService,
  params: LogFilters,
  reader: LogReader,
  deadline: number,
  errorsOnly = false,
): Promise<Partition[]> {
  if (!reader || typeof reader.isAdmin !== "boolean") throw new UnauthorizedException();
  for (const name of ["filter", "text", "pipelineId", "language", "level"] as const) {
    validateText(params[name], name);
  }
  const from = toDate(params.from, "from");
  const to = toDate(params.to, "to");
  if (from && to && from >= to) throw new BadRequestException("from must precede to");
  const converted = params.filter
    ? queryService.convert(params.language ?? "rsql", "mongodb", params.filter).filter as Document
    : {};
  if (!reader.isAdmin && !reader.pipelineIds?.length) return [];
  const flat = buildFilter(params, reader, converted, false, from, to, errorsOnly);
  const rotated = buildFilter(params, reader, converted, true, from, to, errorsOnly);
  const names = await mongo.listCollectionNames({}, remaining(deadline));
  const registry = new Map<string, Document>();
  if (names.includes(REGISTRY)) {
    const records = await mongo.collection(REGISTRY).find({ status: { $ne: "dropped" } }, {
      projection: { name: 1, minEventTime: 1, maxEventTime: 1, eventBoundsVersion: 1 },
      ...queryBudget(deadline),
    }).toArray();
    for (const record of records) registry.set(record.name, record);
  }
  const parts: Partition[] = [];
  for (const name of names) {
    if (name === "logs") {
      parts.push({ name, rotated: false, filter: flat });
      continue;
    }
    const meta = registry.get(name);
    // Only the storage registry vouches for custom prefixes. Never derive names from request data.
    if (!PERIOD.test(name) || (!meta && name.replace(PERIOD, "") !== "logs")) continue;
    // Rotation time can be days after event time. Unknown bounds must stay searchable.
    let maxTime: number | undefined;
    if (meta?.eventBoundsVersion === 1 && meta.minEventTime instanceof Date &&
        meta.maxEventTime instanceof Date && meta.minEventTime <= meta.maxEventTime) {
      if ((from && meta.maxEventTime < from) || (to && meta.minEventTime >= to)) continue;
      maxTime = meta.maxEventTime.getTime();
    }
    parts.push({ name, rotated: true, filter: rotated, maxTime });
  }
  return parts.sort((a, b) => (b.maxTime ?? Infinity) - (a.maxTime ?? Infinity) ||
    (a.name < b.name ? 1 : -1));
}
