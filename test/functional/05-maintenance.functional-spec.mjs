import test from "node:test";
import assert from "node:assert/strict";
import { post } from "./http-client.mjs";

test("reload confirms a replica or explicitly signals unavailability", async () => {
  const response = await post("/maintenance/reload-pipelines", {});
  if (!process.env.INGESTOR_URL) return assert.equal(response.status, 503);
  assert.equal(response.body.result?.reloaded, true);
  assert.equal(response.body.scope, "one-replica");
});

test("calendar rotation is never acknowledged as manually executed", async () => {
  assert.equal((await post("/maintenance/rotate", {})).status, 501);
});
