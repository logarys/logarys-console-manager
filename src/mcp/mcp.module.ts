import { Module } from "@nestjs/common";
import { ConfigManagementModule } from "../config/config-management.module.js";
import { AuthModule } from "../auth/auth.module.js";
import { LogsModule } from "../logs/logs.module.js";
import { McpController } from "./mcp.controller.js";
import { McpService } from "./mcp.service.js";

@Module({
  imports: [AuthModule, LogsModule, ConfigManagementModule],
  controllers: [McpController],
  providers: [McpService],
})
export class McpModule {}
