import { Controller, Get, Headers, Param, UnauthorizedException } from "@nestjs/common";
import { timingSafeEqual } from "node:crypto";
import { Public } from "../auth/auth.decorator.js";
import { LogsService } from "./logs.service.js";

// Dedicated non-user identity, scoped to a single configured pipeline.
// Return only the match count for the synthetic marker, never the log itself.
@Controller("health")
export class MarkerController {
  constructor(private readonly logs: LogsService) {}

  @Get("marker/:id")
  @Public()
  async check(@Param("id") id: string, @Headers("authorization") auth?: string) {
    const key = process.env.LOGARYS_MARKER_TOKEN;
    const pipelineId = process.env.LOGARYS_MARKER_PIPELINE;
    const provided = Buffer.from(auth ?? "");
    const expected = Buffer.from("Bearer " + key);
    if (!key || key.length < 32 || !pipelineId || !/^[0-9a-f]{32}$/.test(id) ||
        provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new UnauthorizedException();
    }
    const items = await this.logs.search({
      text: "logarys-probe-" + id, pipelineId, limit: 2, skip: 0,
      from: new Date(Date.now() - 300000).toISOString(),
    }, { isAdmin: false, pipelineIds: [pipelineId] });
    return { count: items.length };
  }
}
