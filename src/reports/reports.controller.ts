import { Controller, Get, Query, Req } from "@nestjs/common";
import { LogReader } from "../logs/log-query.js";
import { ReportParams, ReportsService } from "./reports.service.js";

@Controller("reports")
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get("errors/by-type")
  errorsByType(@Query() query: ReportParams, @Req() request: { user: LogReader }) {
    return this.reportsService.errorsByType(query, request.user);
  }

  @Get("errors/by-host")
  errorsByHost(@Query() query: ReportParams, @Req() request: { user: LogReader }) {
    return this.reportsService.errorsByHost(query, request.user);
  }

  @Get("errors/by-source")
  errorsBySource(@Query() query: ReportParams, @Req() request: { user: LogReader }) {
    return this.reportsService.errorsBySource(query, request.user);
  }

  @Get("errors/progression")
  errorsProgression(@Query() query: ReportParams, @Req() request: { user: LogReader }) {
    return this.reportsService.errorsProgression(query, request.user);
  }
}
