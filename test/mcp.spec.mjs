import assert from "node:assert/strict";
import test from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { LogsService } from "../dist/logs/logs.service.js";
import { McpService } from "../dist/mcp/mcp.service.js";

async function adminClient(t, logs, config = {}) {
  const server = new McpService(logs, config).createServer({ isAdmin: true });
  const client = new Client({ name: "test", version: "1.0" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(remote), client.connect(local)]);
  t.after(() => Promise.all([client.close(), server.close()]));
  return (name, args = {}) => client.callTool({ name, arguments: args });
}

test("MCP limits administrator discovery to pipeline IDs and names and paginates", async t => {
  const rows = Array.from({ length: 101 }, (_, i) => ({
    id: "p" + i, security: { token: "hidden" }, config: { secret: "hidden" },
  }));
  const call = await adminClient(t, {}, {
    async listPipelines({ skip, limit }) { return rows.slice(skip, skip + limit); },
  });
  const first = await call("list_pipelines");
  assert.doesNotMatch(JSON.stringify(first), /hidden/);
  assert.equal(first.structuredContent.pipelines.length, 100);
  assert.equal(first.structuredContent.nextSkip, 100);
  const last = await call("list_pipelines", { skip: first.structuredContent.nextSkip });
  assert.deepEqual(last.structuredContent, { pipelines: [{ id: "p100", name: "p100" }], nextSkip: null });
});

test("MCP redacts administrator results and bounds messages and aggregate response sizes", async t => {
  const log = {
    pipelineId: "orders", timestamp: new Date(), level: "ERROR", service: "checkout",
    message: "Authorization: Bearer hidden", raw: "hidden", context: { extra: { token: "hidden" } },
  };
  const call = await adminClient(t, {
    async page({ limit }) {
      return { items: Array(limit).fill(log), nextCursor: null };
    },
  });
  const result = await call("search_logs");
  assert.equal(result.structuredContent.count, 20);
  assert.equal(result.structuredContent.items[0].message, "[redacted]");
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
  log.message = "a".repeat(5000);
  const small = await call("search_logs", { limit: 1 });
  assert.equal(small.structuredContent.items[0].message, "a".repeat(2048) + "…");
  const large = await call("search_logs", { limit: 100 });
  assert.equal(large.isError, true);
  assert.equal(large.structuredContent, undefined);
});

test("MCP restricts administrator predicates and never echoes database failures", async t => {
  const mongo = { async listCollectionNames() { throw new Error("hidden connection details"); } };
  const query = { convert() { return { filter: { "context.requestId": "hidden" } }; } };
  const call = await adminClient(t, new LogsService(mongo, query));
  const denied = await call("search_logs", { filter: "context.requestId==hidden" });
  assert.equal(denied.isError, true);
  assert.match(denied.content[0].text, /cannot query/);
  const failed = await call("search_logs");
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /unavailable/);
  assert.doesNotMatch(JSON.stringify([denied, failed]), /hidden/);
});
