import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { Filter, MongoServerError, ObjectId } from "mongodb";
import { validatePipelineConfig, type PipelineRuntimeConfig } from "@logarys/pipeline-validator";
import { MongoService } from "../mongo/mongo.service.js";

export interface PipelineConfig {
  _id?: ObjectId;
  id?: string;
  name?: string;
  enabled: boolean;
  inputType?: string;
  description?: string;
  source?: string;
  parser?: string | PipelineRuntimeConfig["parser"];
  mapping?: PipelineRuntimeConfig["mapping"];
  defaults?: PipelineRuntimeConfig["defaults"];
  publish?: PipelineRuntimeConfig["publish"];
  security?: PipelineRuntimeConfig["security"];
  config?: Record<string, unknown>;
  rules?: unknown[];
  createdAt?: Date;
  updatedAt?: Date;
}

export interface PipelineSearchParams {
  pipelineIds?: string[];
  query?: string;
  name?: string;
  inputType?: string;
  enabled?: string | boolean;
  limit?: number;
  skip?: number;
}

function normalizeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildPipelineLookupFilter(id: string): Filter<PipelineConfig> {
  return ObjectId.isValid(id)
    ? { $or: [{ _id: new ObjectId(id) }, { id }, { name: id }] }
    : { $or: [{ id }, { name: id }] };
}

function canonicalPipeline(input: Partial<PipelineConfig>, id: string): PipelineConfig {
  for (const key of ["id", "source", "name"] as const) {
    if (input[key] !== undefined && typeof input[key] !== "string") throw new BadRequestException(key + " must be a string");
  }
  const name = input.name?.trim() || id;
  const source = input.source?.trim() || id;
  const legacy = input.config ?? {};
  const parser = typeof input.parser === "string"
    ? { type: input.parser }
    : input.parser ?? legacy.parser ?? { type: legacy.format ?? "raw" };
  if (!input.security?.mode) throw new BadRequestException("Choose an explicit security.mode");
  const runtime = {
    id, source, enabled: input.enabled ?? true,
    parser,
    ...(input.mapping !== undefined ? { mapping: input.mapping } : {}),
    defaults: { ...(input.defaults ?? {}), source: input.defaults?.source ?? source },
    publish: input.publish ?? { subject: "logs." + source + ".normalized" },
    security: input.security,
  };
  const validation = validatePipelineConfig(runtime, { document: true, requireDocumentFields: true });
  if (!validation.valid) {
    throw new BadRequestException(validation.errors.map(issue => issue.path + ": " + issue.message));
  }
  return {
    ...runtime,
    parser: runtime.parser as PipelineRuntimeConfig["parser"],
    security: runtime.security as PipelineRuntimeConfig["security"],
    name,
    inputType: input.inputType ?? "http",
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.rules !== undefined ? { rules: input.rules } : {}),
    ...(input.config !== undefined ? { config: input.config } : {}),
  };
}

function parseBoolean(value: string | boolean | undefined): boolean | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }

  if (typeof value === "boolean") {
    return value;
  }

  if (["true", "1", "yes", "enabled"].includes(value.toLowerCase())) {
    return true;
  }

  if (["false", "0", "no", "disabled"].includes(value.toLowerCase())) {
    return false;
  }

  throw new BadRequestException(`Invalid enabled value: ${value}`);
}

@Injectable()
export class ConfigManagementService {
  constructor(private readonly mongo: MongoService) {}

  async listPipelines(params: PipelineSearchParams = {}): Promise<PipelineConfig[]> {
    const filter: Filter<PipelineConfig> = {};
    if (params.pipelineIds) filter.id = { $in: params.pipelineIds };
    const search = params.query ?? params.name;
    const enabled = parseBoolean(params.enabled);

    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [{ name: regex }, { id: regex }, { description: regex }];
    }

    if (params.inputType) {
      if (params.inputType === "http") {
        filter.$and = [{ $or: [{ inputType: "http" }, { inputType: { $exists: false } }] }];
      } else {
        filter.inputType = params.inputType;
      }
    }

    if (enabled !== undefined) {
      filter.enabled = enabled;
    }

    return this.mongo
      .collection<PipelineConfig>("pipelines")
      .find(filter)
      .sort({ name: 1, _id: 1 })
      .skip(params.skip ?? 0)
      .limit(params.limit ?? 100)
      .toArray();
  }

  async createPipeline(input: Omit<PipelineConfig, "_id" | "createdAt" | "updatedAt">): Promise<PipelineConfig> {
    for (const key of ["id", "source", "name"] as const) {
      if (input[key] !== undefined && typeof input[key] !== "string") throw new BadRequestException(key + " must be a string");
    }
    const id = input.id?.trim() || input.source?.trim() || (input.name ? normalizeSlug(input.name) : "");
    if (!id) throw new BadRequestException("Pipeline id, source or name is required");
    const now = new Date();
    const pipeline = { ...canonicalPipeline(input, id), createdAt: now, updatedAt: now };
    try {
      const result = await this.mongo.collection<PipelineConfig>("pipelines").insertOne(pipeline);
      return { ...pipeline, _id: result.insertedId };
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) {
        throw new ConflictException("Pipeline id or source already exists");
      }
      throw error;
    }
  }

  async updatePipeline(id: string, input: Partial<PipelineConfig>): Promise<PipelineConfig> {
    if (!id?.trim()) throw new BadRequestException("Pipeline id is required");
    if (Object.keys(input).length === 0) throw new BadRequestException("No pipeline fields provided for update");
    const current = await this.getPipeline(id);
    const canonicalId = current.id ?? id;
    if (input.id !== undefined && input.id !== canonicalId) {
      throw new BadRequestException("Pipeline id cannot be changed");
    }
    const update = { ...canonicalPipeline({ ...current, ...input }, canonicalId), updatedAt: new Date() };
    try {
      const result = await this.mongo.collection<PipelineConfig>("pipelines").findOneAndUpdate(
        buildPipelineLookupFilter(id), { $set: update }, { returnDocument: "after" },
      );
      if (!result) throw new NotFoundException("Pipeline not found: " + id);
      return result;
    } catch (error) {
      if (error instanceof MongoServerError && error.code === 11000) {
        throw new ConflictException("Pipeline id or source already exists");
      }
      throw error;
    }
  }

  async getPipeline(id: string): Promise<PipelineConfig> {
    const pipeline = await this.mongo.collection<PipelineConfig>("pipelines").findOne(buildPipelineLookupFilter(id));

    if (!pipeline) {
      throw new NotFoundException(`Pipeline not found: ${id}`);
    }

    return pipeline;
  }
}
