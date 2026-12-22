import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createAdapter } from "@logarys/rsql-mongodb-adapter";
import { MongoService } from "../dist/mongo/mongo.service.js";
import { LogsService } from "../dist/logs/logs.service.js";
import { QueryService } from "../dist/query/query.service.js";

test("analytics aggregates all matching events across legacy and rotated partitions", {
  skip: !process.env.LOGARYS_QUERY_TEST_URI,
}, async (t) => {
  const name = "logarys_analytics_test_" + randomUUID().replaceAll("-", "");
  process.env.MONGODB_URI = process.env.LOGARYS_QUERY_TEST_URI;
  process.env.MONGODB_DATABASE = name;
  const mongo = new MongoService();
  await mongo.onModuleInit();
  t.after(async () => {
    try {
      assert.equal(mongo.db.databaseName, name);
      await mongo.db.dropDatabase();
    } finally {
      await mongo.onApplicationShutdown();
    }
  });
  const service = new LogsService(mongo, new QueryService({ get: () => createAdapter() }));
  const reader = { isAdmin: false, pipelineIds: ["orders"] };
  const input = {
    from: "2026-03-01T10:17:12.123Z", to: "2026-03-01T12:18:12.123Z",
    intervalMinutes: 60, groupBy: "level",
  };
  const common = { pipelineId: "orders", timestamp: new Date(input.from), level: "error", service: "api" };
  await mongo.collection("logs").insertMany([
    ...Array.from({ length: 1001 }, () => ({ ...common, host: "web", message: "retry" })),
    { ...common, level: null, host: "hidden@example.invalid" },
    { ...common, timestamp: new Date(input.to) },
    { ...common, pipelineId: "other" },
    { ...common, pipelineId: ["orders", "other"] },
  ]);
  const rotated = (timestamp, level, host) => ({
    source: "gateway",
    payload: {
      pipelineId: "orders",
      normalizedLog: {
        timestamp, level, host, message: "retry",
        context: { service: "api", env: "dev", extra: { errorCode: 404, errorType: "NotFound" } },
      },
    },
  });
  await mongo.collection("logs_2026_03_04").insertMany([
    rotated("2026-03-01T10:17:12.122Z", "DEBUG", "old"),
    rotated("2026-03-01T11:17:12.122Z", "Error", "web"),
    rotated("2026-03-01T11:17:12.123Z", "warning", "web"),
    rotated("2026-03-01T12:18:12.122Z", "token=secret", "private@example.invalid"),
    rotated(input.to, "DEBUG", "later"),
  ]);
  const result = await service.analytics(input, reader);
  assert.equal(result.total, 1005);
  assert.equal(result.otherCount, 0);
  assert.deepEqual(result.histogram, [
    { index: 0, level: "ERROR", count: 1002 },
    { index: 0, level: "INFO", count: 1 },
    { index: 1, level: "WARNING", count: 1 },
    { index: 2, level: "[redacted]", count: 1 },
  ]);
  assert.deepEqual(result.groups[0], { label: "ERROR", count: 1002 });
  const hosts = await service.analytics({ ...input, groupBy: "host" }, reader);
  assert.deepEqual(hosts.groups, [{ label: "web", count: 1003 }, { label: "[redacted]", count: 2 }]);
  const admin = await service.analytics({ ...input, groupBy: "host" }, { isAdmin: true });
  assert.equal(admin.total, 1007);
  assert.doesNotMatch(JSON.stringify(admin), /example|token=/);
  for (const [groupBy, label] of Object.entries({
    source: "gateway", pipelineId: "orders", service: "api", environment: "dev", errorType: "NotFound", errorCode: "404",
  })) {
    const filtered = await service.analytics({
      ...input, groupBy, text: "retry", pipelineId: "orders", level: "Warning", filter: "service==api",
    }, reader);
    assert.deepEqual(filtered.groups, [{ label, count: 1 }]);
    assert.deepEqual(filtered.histogram, [{ index: 1, level: "WARNING", count: 1 }]);
  }
  assert.deepEqual((await service.analytics({ ...input, groupBy: "source" }, reader)).groups,
    [{ label: null, count: 1002 }, { label: "gateway", count: 3 }]);
  assert.equal((await service.analytics({ ...input, pipelineId: "other" }, reader)).total, 0);
  await assert.rejects(service.analytics({ ...input, filter: "context.raw==hidden" }, reader), /Restricted/);
});
