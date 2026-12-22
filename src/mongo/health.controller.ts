import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { Public } from "../auth/auth.decorator.js";
import { MongoService } from "./mongo.service.js";

@Controller("health")
@Public()
export class HealthController {
  constructor(private readonly mongo: MongoService) {}

  @Get("live")
  live() {
    return { status: "ok" };
  }

  @Get("ready")
  async ready() {
    try {
      await this.mongo.collection("users").findOne({}, { projection: { _id: 1 }, maxTimeMS: 2500, signal: AbortSignal.timeout(2500) });
      return { status: "ok" };
    } catch {
      throw new ServiceUnavailableException("Storage unavailable");
    }
  }
}
