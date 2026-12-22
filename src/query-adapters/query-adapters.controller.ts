import { Controller, Get, GoneException, Post, UseGuards } from "@nestjs/common";
import { AdminGuard } from "../auth/admin.guard.js";
import { QueryAdapterRegistryService } from "./query-adapter-registry.service.js";

@Controller("query-adapters")
@UseGuards(AdminGuard)
export class QueryAdaptersController {
  constructor(private readonly registry: QueryAdapterRegistryService) {}

  @Get()
  list() {
    return this.registry.list();
  }

  @Post(["install", "load"])
  retired() {
    throw new GoneException("Include reviewed, locked adapters in the console image at build time.");
  }
}
