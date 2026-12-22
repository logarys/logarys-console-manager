import { HealthController } from "./health.controller.js";
import { Module } from "@nestjs/common";
import { MongoService } from "./mongo.service.js";

@Module({
  controllers: [HealthController],
  providers: [MongoService],
  exports: [MongoService],
})
export class MongoModule {}
