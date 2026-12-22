import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createAdapter } from "@logarys/rsql-mongodb-adapter";
import { MongoService } from "../dist/mongo/mongo.service.js";
import { LogsController } from "../dist/logs/logs.controller.js";
import { LogsService } from "../dist/logs/logs.service.js";
import { ReportsController } from "../dist/reports/reports.controller.js";
import { ReportsService } from "../dist/reports/reports.service.js";
import { QueryService } from "../dist/query/query.service.js";

// Run explicitly with LOGARYS_QUERY_TEST_URI pointing at a disposable test server.
test("search, reports, isolation and stable pagination on mixed partitions", {
  skip: !process.env.LOGARYS_QUERY_TEST_URI,
}, async (t) => {
  const name = "logarys_query_test_" + randomUUID().replaceAll("-", "");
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
  const reader = { user: { isAdmin: false, pipelineIds: ["checkout"] } };
  const admin = { user: { isAdmin: true } };
  const query = new QueryService({ get: () => createAdapter() });
  const logs = new LogsController(new LogsService(mongo, query));
  const reports = new ReportsController(new ReportsService(mongo, query));
  const event = "2026-04-04T20:01:00.000Z";
  const received = new Date("2026-04-08T10:00:04.000Z");
  const range = { from: "2026-04-04T00:00:00Z", to: "2026-04-05T00:00:00Z" };
  const parts = ["logs_2026_04_08", "logs_2026_04_08_05", "custom_2026_W15", "orders_2026_04"];
  const common = {host: "web", source: "checkout", service: "gateway"};
  await mongo.collection("logs").insertMany([
    { ...common, timestamp: new Date(event), message: "old", pipelineId: "checkout", level: "error", errorType: "Timeout" },
    { ...common, timestamp: new Date(range.to), message: "boundary", pipelineId: "checkout", level: "error" },
    { ...common, timestamp: new Date(event), message: "secret", pipelineId: "other", level: "critical" },
    { ...common, timestamp: new Date(event), message: "unassigned", level: "critical" },
  ]);
  for (const [index, partition] of parts.entries()) {
    await mongo.collection("logarys_storage_collections").insertOne({
      _id: partition, name: partition, status: "active", eventBoundsVersion: 1,
      minEventTime: new Date(event), maxEventTime: new Date(event),
    });
    const data = Array.from({length: 4}, (_, i) => ({
      receivedAt: new Date(received.getTime() + (i === 0 ? 1 : 0)),
      payload: {
        pipelineId: i < 3 ? "checkout" : "other",
        normalizedLog: {
          ...common, level: i === 1 ? "CrItICal" : "ERROR", timestamp: event,
          message: "event-" + index + "-" + i,
          context: {service: "gateway", raw: "private-mark", extra: {email: "hidden@example.invalid", errorType: "Timeout"}},
        },
      },
    }));
    await mongo.collection(partition).insertMany(data);
    await mongo.collection(partition).createIndex({"payload.normalizedLog.timestamp": -1, receivedAt: -1, _id: -1});
  }
  const visible = await logs.search(range, reader);
  assert.equal(visible.count, 13);
  assert.equal((await logs.search({...range, level:"error"}, reader)).count, 9);
  assert.equal((await logs.searchWithBody({...range, query:"level==error"}, reader)).count, 9);
  assert.equal((await logs.searchWithBody({...range, filter:"level!=error"}, reader)).count, 4);
  assert.equal((await logs.searchWithBody({...range, filter:"level=in=(error,critical)"}, reader)).count, 13);
  assert.equal((await logs.search({...range, filter:"timestamp>=2026-04-04T00:00:00Z"}, reader)).count, 13);
  assert.equal((await logs.search({...range, filter:"context.extra.errorType==Timeout"}, reader)).count, 12);
  assert.equal((await logs.search({from: range.from}, reader)).count, 14);
  assert.equal((await logs.search({to: range.to}, reader)).count, 13);
  assert.equal((await logs.search({...range, pipelineId: "other", isAdmin: true}, reader)).count, 0);
  assert.equal((await logs.search(range, admin)).count, 19);
  const reportsToTest = [
    ["errorsByType", {value: "Timeout", count: 13}],
    ["errorsByHost", {value: "web", count: 13}],
    ["errorsBySource", {value: "checkout", count: 13}],
    ["errorsProgression", {date: "2026-04-04T20:00:00Z", count: 13}],
  ];
  for (const [method, expected] of reportsToTest) {
    assert.deepEqual(await reports[method]({...range, filter: "service==gateway"}, reader), [expected]);
    assert.deepEqual(await reports[method]({...range, pipelineId: "other"}, reader), []);
    assert.deepEqual(await reports[method]({...range, isAdmin: true}, {user: {isAdmin: false}}), []);
  }
  assert.ok(!JSON.stringify(visible).includes("private-mark"));
  assert.ok(!JSON.stringify(visible).includes("hidden@example.invalid"));
  assert.equal((await logs.search({...range, q: "private-mark"}, reader)).count, 0);
  assert.equal((await logs.search({...range, q: "event-"}, reader)).count, 12);
  await assert.rejects(logs.search({...range, filter: "context.raw==private-mark"}, reader), /Restricted/);
  await assert.rejects(reports.errorsByHost({...range, filter: "context.extra.email==test"}, reader), /Restricted/);
  const pages = [];
  let cursor;
  do {
    const page = await logs.search({...range, cursor, limit: 2}, reader);
    pages.push(...page.items.map(row => row.message));
    cursor = page.nextCursor;
    assert.ok(pages.length <= visible.count);
  } while (cursor);
  assert.deepEqual(pages, visible.items.map(row => row.message));
  assert.equal(new Set(pages).size, visible.count);
  await mongo.collection("logs").insertOne({
    timestamp: new Date(event), pipelineId: "checkout", level: "ERROR", source: "historical",
    message: "Authorization: Bearer private-mark", host: "hidden@example.invalid",
    raw: "private-mark", adminOnly: "private-mark",
  });
  const historical = await logs.search({...range, q: "historical"}, reader);
  assert.equal(historical.count, 1);
  assert.ok(!JSON.stringify(historical).includes("private-mark"));
  assert.equal((await logs.search({...range, q: "private-mark"}, reader)).count, 0);
  assert.equal((await logs.search({...range, filter: "message=contains=private-mark"}, reader)).count, 0);
  assert.deepEqual(await reports.errorsByHost({...range, filter: "source==historical"}, reader), [{value: "[redacted]", count: 1}]);
});
