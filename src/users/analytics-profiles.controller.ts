import { Body, Controller, Delete, Get, Header, Param, Post, Put, Req } from "@nestjs/common";
import type { JwtUserPayload } from "../auth/jwt.service.js";
import type { AnalyticsProfile, ProfileInput } from "./analytics-profile.js";
import { AnalyticsProfilesService } from "./analytics-profiles.service.js";

interface Request {
  user: JwtUserPayload;
}

@Controller("users/me/analytics-profiles")
export class AnalyticsProfilesController {
  constructor(private readonly profiles: AnalyticsProfilesService) {}

  @Get()
  @Header("Cache-Control", "no-store")
  list(@Req() request: Request): Promise<{ profiles: AnalyticsProfile[] }> {
    return this.profiles.list(request.user);
  }

  @Post()
  create(@Req() request: Request, @Body() input: ProfileInput): Promise<AnalyticsProfile> {
    return this.profiles.create(request.user, input);
  }

  @Put(":id")
  update(@Req() request: Request, @Param("id") id: string, @Body() input: ProfileInput): Promise<AnalyticsProfile> {
    return this.profiles.update(request.user, id, input);
  }

  @Delete(":id")
  delete(@Req() request: Request, @Param("id") id: string): Promise<{ deleted: true }> {
    return this.profiles.delete(request.user, id);
  }
}
