import { Module, OnModuleInit } from "@nestjs/common";
import { QueryAdapterRegistryService } from "./query-adapter-registry.service.js";
import { QueryAdaptersController } from "./query-adapters.controller.js";
import { createAdapter as createRsqlMongoDbAdapter } from "@logarys/rsql-mongodb-adapter";

@Module({
  controllers: [QueryAdaptersController],
  providers: [
    QueryAdapterRegistryService,
  ],
  exports: [
    QueryAdapterRegistryService,
  ],
})
export class QueryAdaptersModule implements OnModuleInit {
  constructor(private readonly registry: QueryAdapterRegistryService) {}

  onModuleInit(): void {
    this.registry.register(createRsqlMongoDbAdapter());
  }
}
