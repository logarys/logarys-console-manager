import test from "node:test";
import assert from "node:assert/strict";
import { post } from "./http-client.mjs";

const input = {
  groupBy: "source", intervalMinutes: 60,
  from: "2026-04-01T00:00:00Z", to: "2026-04-08T00:00:00Z",
};

test("both analytics routes require authentication and enforce the reader's pipeline permissions", async () => {
  for (const path of ["/logs/analytics", "/api/logs/analytics"]) {
    assert.equal((await post(path, input, { auth: false })).status, 401);
    const response = await post(path, { ...input, isAdmin: true }, { auth: "regular" });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, { total: 0, histogram: [], groups: [], otherCount: 0 });
    assert.equal((await post(path, { ...input, groupBy: "message" })).status, 400);
  }
});
