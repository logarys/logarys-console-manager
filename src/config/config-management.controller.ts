import { NotFoundException, Body, Controller, Get, Param, Patch, Post, Put, Query, Req, UseGuards } from "@nestjs/common";
import { AdminGuard } from "../auth/admin.guard.js";
import { ConfigManagementService, PipelineConfig } from "./config-management.service.js";
import { parsePositiveInteger } from "../common/http-error.js";

@Controller()
export class ConfigManagementController {
  constructor(private readonly service: ConfigManagementService) {}

  @Get(["pipelines", "api/pipelines", "configs/pipelines", "api/configs/pipelines"])
  async listPipelines(
    @Req() request: { user?: { isAdmin?: boolean; pipelineIds?: string[] } },
    @Query("query") query?: string,
    @Query("q") q?: string,
    @Query("name") name?: string,
    @Query("inputType") inputType?: string,
    @Query("enabled") enabled?: string,
    @Query("limit") limitValue?: string,
    @Query("skip") skipValue?: string,
  ) {
    const pipelines = await this.service.listPipelines({
      pipelineIds: request.user?.isAdmin ? undefined : request.user?.pipelineIds ?? [],
      query: query ?? q,
      name,
      inputType,
      enabled,
      limit: parsePositiveInteger(limitValue, 100, 1000),
      skip: skipValue === undefined ? 0 : Number(skipValue),
    });
    return request.user?.isAdmin ? pipelines : pipelines.map(pipelineSummary);
  }

  @Get(["pipelines/:id", "api/pipelines/:id", "configs/pipelines/:id", "api/configs/pipelines/:id"])
  async getPipeline(@Param("id") id: string, @Req() request: { user?: { isAdmin?: boolean; pipelineIds?: string[] } }) {
    const pipeline = await this.service.getPipeline(id);
    if (request.user?.isAdmin) return pipeline;
    if (!pipeline.id || !request.user?.pipelineIds?.includes(pipeline.id)) throw new NotFoundException();
    return pipelineSummary(pipeline);
  }

  @UseGuards(AdminGuard)
  @Post(["pipelines", "api/pipelines", "configs/pipelines", "api/configs/pipelines"])
  createPipeline(@Body() body: Omit<PipelineConfig, "_id" | "createdAt" | "updatedAt">) {
    return this.service.createPipeline(body);
  }

  @UseGuards(AdminGuard)
  @Put(["pipelines/:id", "api/pipelines/:id", "configs/pipelines/:id", "api/configs/pipelines/:id"])
  updatePipeline(@Param("id") id: string, @Body() body: Partial<PipelineConfig>) {
    return this.service.updatePipeline(id, body);
  }

  @UseGuards(AdminGuard)
  @Patch(["pipelines/:id", "api/pipelines/:id", "configs/pipelines/:id", "api/configs/pipelines/:id"])
  patchPipeline(@Param("id") id: string, @Body() body: Partial<PipelineConfig>) {
    return this.service.updatePipeline(id, body);
  }
}

// Never expose credentials or unrestricted runtime configuration to read-only users.
function pipelineSummary(pipeline: PipelineConfig) {
  return {
    id: pipeline.id,
    name: pipeline.name ?? pipeline.id,
    source: pipeline.source,
    enabled: pipeline.enabled,
    inputType: pipeline.inputType ?? "http",
    parser: typeof pipeline.parser === "string" ? { type: pipeline.parser } : { type: pipeline.parser?.type },
  };
}
