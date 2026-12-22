import { BadRequestException } from "@nestjs/common";
import { Document, ObjectId } from "mongodb";
import { field, Partition } from "./log-query.js";

// Partition name breaks ties across collections, even when two documents share the same _id.
export interface Position {
  time: number;
  name: string;
  received: number;
  id: ObjectId | string;
}

export function compare(a: Position, b: Position): number {
  if (a.time !== b.time) return b.time - a.time;
  if (a.name !== b.name) return a.name < b.name ? 1 : -1;
  if (a.received !== b.received) return b.received - a.received;
  if (typeof a.id !== typeof b.id) return typeof a.id === "string" ? 1 : -1;
  return String(a.id) === String(b.id) ? 0 : String(a.id) < String(b.id) ? 1 : -1;
}

export function encodeCursor(position: Position): string {
  const { time, name, received, id } = position;
  return Buffer.from(JSON.stringify([time, name, received, String(id), typeof id === "string"])).toString("base64url");
}

export function parseCursor(value?: string): Position | undefined {
  if (value === undefined) return;
  try {
    if (typeof value !== "string" || value.length > 2048 || !/^[\w-]+$/.test(value)) throw new Error();
    const data = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(data) || data.length !== 5) throw new Error();
    const [time, name, received, id, stringId] = data;
    if (typeof name !== "string" || typeof id !== "string" || typeof stringId !== "boolean" ||
        !Number.isSafeInteger(time) || !Number.isSafeInteger(received) ||
        !Number.isFinite(new Date(time).getTime()) || !Number.isFinite(new Date(received).getTime())) throw new Error();
    return { time, name, received, id: stringId ? id : new ObjectId(id) };
  } catch {
    throw new BadRequestException("Invalid log cursor");
  }
}

export function after(part: Partition, position?: Position): Document {
  if (!position) return {};
  const key = field("timestamp", part.rotated);
  const date = new Date(position.time);
  const timestamp = part.rotated ? date.toISOString() : date;
  if (part.name !== position.name) {
    return { [key]: part.name < position.name ? { $lte: timestamp } : { $lt: timestamp } };
  }
  const terms: Document[] = [{ [key]: { $lt: timestamp } }];
  const equal: Document = { [key]: timestamp };
  if (part.rotated) {
    const received = new Date(position.received);
    terms.push({ ...equal, receivedAt: { $lt: received } });
    equal.receivedAt = received;
  }
  terms.push({ ...equal, _id: { $lt: position.id } });
  if (position.id instanceof ObjectId) terms.push({ ...equal, _id: { $type: "string" } });
  return { $or: terms };
}
