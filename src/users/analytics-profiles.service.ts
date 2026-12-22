import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { Document } from "mongodb";
import { randomUUID } from "node:crypto";
import type { JwtUserPayload } from "../auth/jwt.service.js";
import { readerFields } from "../logs/reader-view.js";
import { MongoService } from "../mongo/mongo.service.js";
import { QueryService } from "../query/query.service.js";
import { type AnalyticsProfile, type ProfileInput, validateProfile } from "./analytics-profile.js";
import type { User } from "./user.entity.js";

const MAX_PROFILES = 25;

@Injectable()
export class AnalyticsProfilesService {
  constructor(private readonly mongo: MongoService, private readonly query: QueryService) {}

  private users() {
    return this.mongo.collection<User>("users");
  }

  private profile(user: JwtUserPayload, id: string, input: ProfileInput): AnalyticsProfile {
    const { name, settings } = validateProfile(input);
    if (settings.filter) {
      const { filter } = this.query.convert("rsql", "mongodb", settings.filter);
      if (!user.isAdmin) readerFields(filter as Document);
    }
    return { id, name, settings };
  }

  async list(user: JwtUserPayload): Promise<{ profiles: AnalyticsProfile[] }> {
    const owner = await this.users().findOne(
      { id: user.sub, isEnabled: true },
      { projection: { analyticsProfiles: 1, _id: 0 } },
    );
    if (!owner) throw new NotFoundException("User not found");
    return { profiles: owner.analyticsProfiles ?? [] };
  }

  async create(user: JwtUserPayload, input: ProfileInput): Promise<AnalyticsProfile> {
    const profile = this.profile(user, randomUUID(), input);
    // Test quota and name uniqueness in the write itself, even across replicas.
    const result = await this.users().updateOne({
      id: user.sub, isEnabled: true,
      [`analyticsProfiles.${MAX_PROFILES - 1}`]: { $exists: false },
      "analyticsProfiles.name": { $ne: profile.name },
    }, { $push: { analyticsProfiles: profile } });
    if (!result.matchedCount) {
      throw new ConflictException(`Choose a unique profile name (maximum ${MAX_PROFILES} profiles)`);
    }
    return profile;
  }

  async update(user: JwtUserPayload, id: string, input: ProfileInput): Promise<AnalyticsProfile> {
    const profile = this.profile(user, id, input);
    const target = { id: user.sub, isEnabled: true, "analyticsProfiles.id": id };
    const result = await this.users().updateOne({
      ...target,
      analyticsProfiles: { $not: { $elemMatch: { name: profile.name, id: { $ne: id } } } },
    }, { $set: { "analyticsProfiles.$[profile]": profile } }, { arrayFilters: [{ "profile.id": id }] });
    if (!result.matchedCount) {
      if (!await this.users().findOne(target, { projection: { _id: 1 } })) {
        throw new NotFoundException("Analytics profile not found");
      }
      throw new ConflictException("Profile name already exists");
    }
    return profile;
  }

  async delete(user: JwtUserPayload, id: string): Promise<{ deleted: true }> {
    const result = await this.users().updateOne(
      { id: user.sub, isEnabled: true },
      { $pull: { analyticsProfiles: { id } } },
    );
    if (!result.modifiedCount) throw new NotFoundException("Analytics profile not found");
    return { deleted: true };
  }
}
