import { Injectable, OnApplicationBootstrap } from "@nestjs/common";
import { MongoService } from "../mongo/mongo.service.js";
import { UsersService } from "./users.service.js";

@Injectable()
export class UsersInitService implements OnApplicationBootstrap {
  constructor(private readonly users: UsersService, private readonly mongo: MongoService) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.users.ensureIndexes();
    if (process.env.ADMIN_INIT_ENABLED !== "true") return;
    const history = this.mongo.collection<{ _id: string; createdAt: Date }>("logarys_bootstrap");
    const marker = { _id: "initial-admin" };
    if (await history.findOne(marker)) return;

    const admins = this.mongo.collection("users");
    if (!(await admins.findOne({ isAdmin: true }))) {
      const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password } = process.env;
      if (!email || !password) throw new Error("Missing first administrator credentials");
      try {
        await this.users.create({
          name: process.env.ADMIN_NAME ?? "Administrator",
          email, password, isAdmin: true,
        });
      } catch (error) {
        // A concurrent replica may already have completed the unique insert.
        if (!(await admins.findOne({ email: email.toLowerCase(), isAdmin: true }))) throw error;
      }
    }
    await history.updateOne(marker, { $setOnInsert: { createdAt: new Date() } }, { upsert: true });
  }
}
