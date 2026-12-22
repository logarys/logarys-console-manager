import { Controller, NotImplementedException, Post, UseGuards } from "@nestjs/common";
import { AdminGuard } from "../auth/admin.guard.js";
import { MaintenanceService } from "./maintenance.service.js";

@Controller("maintenance")
@UseGuards(AdminGuard)
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}

  @Post("reload-pipelines")
  reloadPipelines() {
    return this.maintenance.run("reload");
  }

  @Post("reindex")
  reindex() {
    return this.maintenance.run("reindex");
  }

  @Post("rotate")
  rotate() {
    throw new NotImplementedException("Rotation follows the storage calendar. Manual rotation is unavailable.");
  }
}
