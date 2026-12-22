import { ForbiddenException } from "@nestjs/common";
import type { Document } from "mongodb";
import type { LogDocument } from "./log-document.js";

// A historical record can predate producer-side redaction. Restrict both the
// returned record and the predicates a reader can use to infer hidden fields.
const READER_FIELDS = new Set([
  "timestamp", "level", "host", "source", "message", "normalizedMessage",
  "service", "environment", "errorType", "errorCode",
  "context.service", "context.env", "context.durationMs",
  "context.extra.errorType", "context.extra.errorCode",
]);

export const SENSITIVE_TEXT = /@|^\s*[[{]|\b(?:Bearer|Basic)\s+|\b(?:sk|rk)_(?:live|test)_|\bwhsec_|(?:authorization|cookie|password|passwd|secret|api[-_]?key|token|args|body|payload)["']?\s*[:=]/i;

export function readerFields(expression: Document, fields = new Set<string>()): Set<string> {
  for (const [key, condition] of Object.entries(expression)) {
    if (["$and", "$or", "$nor"].includes(key) && Array.isArray(condition)) {
      for (const child of condition) readerFields(child, fields);
    } else {
      if (!READER_FIELDS.has(key)) throw new ForbiddenException("Restricted log field");
      fields.add(key);
    }
  }
  return fields;
}

export function visibleText(value: unknown): string | undefined {
  if (value == null) return;
  if (typeof value === "number") return String(value);
  return typeof value === "string" && !SENSITIVE_TEXT.test(value) ? value : "[redacted]";
}

export function readerView(log: LogDocument): LogDocument {
  const extra = log.context?.extra as Record<string, unknown> | undefined;
  return {
    _id: log._id,
    pipelineId: log.pipelineId,
    timestamp: log.timestamp,
    level: visibleText(log.level) ?? "INFO",
    host: visibleText(log.host),
    source: visibleText(log.source),
    message: visibleText(log.message),
    normalizedMessage: visibleText(log.normalizedMessage),
    service: visibleText(log.service),
    environment: visibleText(log.environment),
    errorType: visibleText(log.errorType),
    errorCode: visibleText(log.errorCode),
    context: {
      service: visibleText(log.context?.service),
      env: visibleText(log.context?.env),
      durationMs: typeof log.context?.durationMs === "number" ? log.context.durationMs : undefined,
      extra: { errorType: visibleText(extra?.errorType), errorCode: visibleText(extra?.errorCode) },
    },
  };
}
