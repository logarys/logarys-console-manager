import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { MongoService } from "../mongo/mongo.service.js";
import { PasswordService } from "../auth/password.service.js";
import { toSafeUser, User } from "./user.entity.js";

export interface CreateUserDto {
  name: string;
  email: string;
  password: string;
  isAdmin?: boolean;
  isEnabled?: boolean;
  pipelineIds?: string[];
}

export interface UpdateUserDto {
  name?: string;
  email?: string;
  password?: string;
  isAdmin?: boolean;
  isEnabled?: boolean;
  pipelineIds?: string[];
}

@Injectable()
export class UsersService {
  constructor(private readonly mongo: MongoService) {}

  private collection() {
    return this.mongo.collection<User>("users");
  }

  async ensureIndexes(): Promise<void> {
    await this.collection().createIndex({ id: 1 }, { unique: true });
    await this.collection().createIndex({ email: 1 }, { unique: true });
  }

  async openSession(user: User, sid: string): Promise<boolean> {
    // Bind issuance atomically to the password checked at login. Cap concurrent sessions.
    const result = await this.collection().updateOne(
      { id: user.id, password: user.password, isEnabled: true },
      { $push: { sessionIds: { $each: [sid], $slice: -64 } } },
    );
    return result.matchedCount === 1;
  }

  async closeSession(id: string, sid: string): Promise<void> {
    await this.collection().updateOne({ id }, { $pull: { sessionIds: sid } });
  }

  private scopes(value: unknown): string[] {
    if (!Array.isArray(value) || value.length > 256 || value.some(id =>
      typeof id !== "string" || !id.trim() || id.length > 128 || id.trim() !== id
    )) throw new BadRequestException("Invalid pipelineIds");
    return [...new Set<string>(value)];
  }

  private validateFlags(dto: UpdateUserDto): void {
    for (const key of ["isAdmin", "isEnabled"] as const) {
      if (dto[key] !== undefined && typeof dto[key] !== "boolean") {
        throw new BadRequestException(key + " must be a boolean");
      }
    }
  }

  async list() {
    const users = await this.collection().find({}, { projection: { analyticsProfiles: 0 } }).sort({ name: 1 }).toArray();

    return users.map(toSafeUser);
  }

  async findById(id: string) {
    const user = await this.collection().findOne({ id }, { projection: { analyticsProfiles: 0 } });

    if (!user) {
      throw new NotFoundException("User not found");
    }

    return user;
  }

  async findByEmail(email: string) {
    return this.collection().findOne({ email: email.toLowerCase() }, { projection: { analyticsProfiles: 0 } });
  }

  async create(dto: CreateUserDto) {
    this.validateFlags(dto);
    this.validateCreate(dto);

    const email = dto.email.toLowerCase();
    const existing = await this.findByEmail(email);

    if (existing) {
      throw new ConflictException("Email already exists");
    }

    const now = new Date();
    const user: User = {
      id: randomUUID(),
      name: dto.name.trim(),
      email,
      password: await PasswordService.hash(dto.password),
      pipelineIds: this.scopes(dto.pipelineIds ?? []),
      isAdmin: dto.isAdmin ?? false,
      isEnabled: dto.isEnabled ?? true,
      createdAt: now,
      updatedAt: now,
    } as User;

    await this.collection().insertOne(user);

    return toSafeUser(user);
  }

  async update(id: string, dto: UpdateUserDto) {
    this.validateFlags(dto);
    const current = await this.findById(id);
    const update: Partial<User> = { updatedAt: new Date() };

    if (dto.name !== undefined) {
      if (!dto.name.trim()) {
        throw new BadRequestException("Name is required");
      }

      update.name = dto.name.trim();
    }

    if (dto.email !== undefined) {
      const email = dto.email.toLowerCase().trim();

      if (!this.isValidEmail(email)) {
        throw new BadRequestException("Invalid email");
      }

      const existing = await this.findByEmail(email);

      if (existing && existing.id !== id) {
        throw new ConflictException("Email already exists");
      }

      update.email = email;
    }

    if (dto.pipelineIds !== undefined) update.pipelineIds = this.scopes(dto.pipelineIds);
    if (dto.password !== undefined || dto.isEnabled === false ||
        (dto.isAdmin !== undefined && dto.isAdmin !== current.isAdmin)) {
      update.sessionIds = [];
    }
    if (dto.password !== undefined) {
      this.validatePassword(dto.password);
      update.password = await PasswordService.hash(dto.password);
    }

    if (dto.isAdmin !== undefined) {
      update.isAdmin = dto.isAdmin;
    }

    if (dto.isEnabled !== undefined) {
      update.isEnabled = dto.isEnabled;
    }

    await this.collection().updateOne({ id: current.id }, { $set: update });

    const updated = await this.findById(id);

    return toSafeUser(updated);
  }

  async updatePasswordByEmail(email: string, password: string) {
    const user = await this.findByEmail(email);

    if (!user) {
      throw new NotFoundException("User not found");
    }

    return this.update(user.id, { password });
  }

  async disable(id: string) {
    return this.update(id, { isEnabled: false });
  }

  async delete(id: string) {
    await this.findById(id);
    await this.collection().deleteOne({ id });

    return { deleted: true };
  }

  private validateCreate(dto: CreateUserDto): void {
    if (!dto.name?.trim()) {
      throw new BadRequestException("Name is required");
    }

    if (!this.isValidEmail(dto.email)) {
      throw new BadRequestException("Invalid email");
    }

    this.validatePassword(dto.password);
  }

  private validatePassword(password: string): void {
    if (typeof password !== "string" || password.length > 1024 || password.length < 8) {
      throw new BadRequestException("Password must contain at least 8 characters");
    }
  }

  private isValidEmail(email?: string): boolean {
    return !!email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  }
}
