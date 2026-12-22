import test from "node:test";
import assert from "node:assert/strict";
import { LogsService } from "../dist/logs/logs.service.js";

const request = {
  from: "2026-03-01T10:27:00Z", to: "2026-03-08T10:27:00Z",
  intervalMinutes: 60, groupBy: "host",
};
const reader = { isAdmin: false, pipelineIds: ["orders"] };
const empty = { total: 0, histogram: [], groups: [], otherCount: 0 };

test("analytics validates dates, dimensions, limits and filter types before reading", async () => {
  const service = new LogsService({}, {});
  for (const patch of [
    { from: undefined }, { to: {} }, { to: "bad" }, { from: "2026-02-31T12:00:00Z" },
    { from: request.to }, { to: "2026-02-28T00:00:00Z" },
    { to: "2026-06-01T00:00:00Z", intervalMinutes: 1440 },
    { intervalMinutes: 30 }, { intervalMinutes: 61 }, { intervalMinutes: "60" },
    { groupBy: "context.raw" }, { groupBy: "$source" }, { groupBy: ["level"] },
    { text: false }, { filter: "x".repeat(4097) }, { level: "token=abc" },
    { pipelineId: { $ne: null } }, { level: "x".repeat(129) },
  ]) {
    await assert.rejects(service.analytics({ ...request, ...patch }, reader), (e) => e.getStatus() === 400);
  }
  await assert.rejects(service.analytics(null, reader), (e) => e.getStatus() === 400);
  await assert.rejects(service.analytics(request), (e) => e.getStatus() === 401);
  assert.deepEqual(await service.analytics({ ...request, isAdmin: true }, { isAdmin: false }), empty);
});

function fakeService(partitions) {
  return new LogsService({
    async listCollectionNames() { return Object.keys(partitions); },
    collection(name) {
      return {
        aggregate(stages, options) {
          assert.ok(options.maxTimeMS > 0 && options.maxTimeMS <= 8000);
          assert.equal(options.allowDiskUse, false);
          const pipelineField = name === "logs" ? "pipelineId" : "payload.pipelineId";
          assert.deepEqual(stages[0].$match.$and[0][pipelineField].$in, ["orders"]);
          return { async toArray() { return [partitions[name]]; } };
        },
      };
    },
  }, {});
}

test("top ten and remainder are computed globally after combining late arrivals", async () => {
  const partition = (prefix) => ({
    histogram: [{ _id: { level: prefix === "a" ? "eRRoR" : "ERROR", index: 4 }, count: 32 }],
    groups: [
      ...Array.from({ length: 10 }, (_, i) => ({ _id: prefix + i, count: 3 })),
      { _id: "shared", count: 2 },
    ],
  });
  const service = fakeService({ logs: partition("a"), logs_2026_04: partition("b") });
  const result = await service.analytics(request, reader);
  assert.deepEqual(result.histogram, [{ level: "ERROR", index: 4, count: 64 }]);
  assert.equal(result.total, 64);
  assert.equal(result.groups.length, 10);
  assert.deepEqual(result.groups[0], { label: "shared", count: 4 });
  assert.equal(result.otherCount, 33);
});

test("analytics refuses excessive cardinality instead of returning partial counts", async () => {
  for (const counts of [
    { groups: [], histogram: Array.from({ length: 65 }, (_, i) => ({ _id: { level: String(i), index: 1 }, count: 1 })) },
    { groups: Array(10_001), histogram: [] },
  ]) {
    await assert.rejects(fakeService({ logs: counts }).analytics(request, reader), (e) => e.getStatus() === 422);
  }
});
