import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query, Req } from "@nestjs/common";
import { parsePositiveInteger } from "../common/http-error.js";
import type { AnalyticsInput } from "./analytics-query.js";
import type { AnalyticsResult } from "./analytics.js";
import { LogReader, validateText } from "./log-query.js";
import { LogsService } from "./logs.service.js";

function looksLikeRsql(value?: string): boolean {
  if (!value) {
    return false;
  }

  return [
    "==",
    "!=",
    ">=",
    "<=",
    "=gt=",
    "=ge=",
    "=lt=",
    "=le=",
    "=in=",
    "=out=",
    "=contains=",
    "=starts=",
    "=ends=",
    "=exists=",
    "=regex=",
  ].some((operator) => value.includes(operator));
}

function resolveSearchInputs(filter?: string, query?: string, q?: string, search?: string): { filter?: string; text?: string } {
  if (filter) {
    return {
      filter,
      text: query ?? q ?? search,
    };
  }

  if (looksLikeRsql(query)) {
    return {
      filter: query,
      text: q ?? search,
    };
  }

  return {
    text: query ?? q ?? search,
  };
}

interface SearchInput {
  filter?: string;
  query?: string;
  q?: string;
  search?: string;
  language?: string;
  pipelineId?: string;
  level?: string;
  from?: string;
  to?: string;
  limit?: string | number;
  skip?: string | number;
  cursor?: string;
}

@Controller()
export class LogsController {
  constructor(private readonly logsService: LogsService) {}

  @Get(["logs", "api/logs"])
  search(@Query() input: SearchInput, @Req() request: { user: LogReader }) {
    return this.run(input, request.user);
  }

  @Post(["logs/search", "api/logs/search"])
  searchWithBody(@Body() input: SearchInput, @Req() request: { user: LogReader }) {
    return this.run(input, request.user);
  }

  @Post(["logs/analytics", "api/logs/analytics"])
  @HttpCode(200)
  analytics(@Body() input: AnalyticsInput, @Req() request: { user: LogReader }): Promise<AnalyticsResult> {
    return this.logsService.analytics(input, request.user);
  }

  private async run(input: SearchInput, reader: LogReader) {
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new BadRequestException("Invalid log query");
    for (const key of ["filter", "query", "q", "search"] as const) validateText(input[key], key);
    for (const key of ["limit", "skip"] as const) {
      const value = input[key];
      if (value !== undefined && typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) {
        throw new BadRequestException(`Invalid ${key}`);
      }
    }
    const resolved = resolveSearchInputs(input.filter, input.query, input.q, input.search);
    const { items, nextCursor } = await this.logsService.page({
      query: resolved.filter,
      text: resolved.text,
      pipelineId: input.pipelineId,
      level: input.level,
      from: input.from,
      to: input.to,
      language: input.language,
      limit: parsePositiveInteger(input.limit, 100, 1000),
      skip: Number(input.skip ?? 0),
      cursor: input.cursor,
    }, reader);
    return {
      count: items.length,
      nextCursor,
      items: items.map((log) => ({ ...log, humanMessage: this.logsService.humanize(log) })),
    };
  }
}
