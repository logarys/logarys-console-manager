import { Module } from "@nestjs/common";
import { MongoModule } from "../mongo/mongo.module.js";
import { QueryModule } from "../query/query.module.js";
import { AnalyticsProfilesController } from "./analytics-profiles.controller.js";
import { AnalyticsProfilesService } from "./analytics-profiles.service.js";
import { UsersController } from "./users.controller.js";
import { UsersInitService } from "./users-init.service.js";
import { UsersService } from "./users.service.js";

@Module({
  imports: [MongoModule, QueryModule],
  controllers: [UsersController, AnalyticsProfilesController],
  providers: [UsersService, UsersInitService, AnalyticsProfilesService],
  exports: [UsersService],
})
export class UsersModule {}
