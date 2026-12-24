import assert from "node:assert/strict";
import test from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { assertOk, createRegularUser, del, get, getRegularToken, patch, post } from "./http-client.mjs";

const protocolVersion = "2025-11-25";
const accept = "application/json, text/event-stream";
const headers = { Accept: accept, "MCP-Protocol-Version": protocolVersion };
const list = { jsonrpc: "2.0", id: 2, method: "tools/list" };

async function reader(t) {
  const user = await createRegularUser("mcp");
  t.after(() => del("/users/" + user.id));
  const auth = await getRegularToken(user);
  return { id: user.id, auth };
}

async function connect(t, auth, mode = "auto", route = "/mcp") {
  const client = new Client({ name: "test", version: "1.0" }, { versionNegotiation: { mode } });
  t.after(() => client.close());
  const base = process.env.LOGARYS_CONSOLE_URL ?? "http://localhost:3000";
  await client.connect(new StreamableHTTPClientTransport(new URL(base + route), {
    requestInit: { headers: { Authorization: "Bearer " + auth } },
  }));
  return client;
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, JSON.stringify(result.content));
  const { content, structuredContent } = result;
  assert.equal(content[0].type, "text");
  assert.deepEqual(JSON.parse(content[0].text), structuredContent);
  return structuredContent;
}

test("MCP requires a live bearer token, even with a valid browser cookie", async t => {
  const { auth } = await reader(t);
  assert.equal((await post("/mcp", list, { auth: false, headers })).status, 401);
  const browser = { ...headers, Cookie: "logarys_session=" + auth, "X-Logarys-UI": "1" };
  assert.equal((await post("/mcp", list, { auth: false, headers: browser })).status, 401);
  const foreign = { ...headers, Origin: "https://untrusted.invalid" };
  assert.equal((await post("/mcp", list, { auth, headers: foreign })).status, 403);
  assert.equal((await post("/mcp", list, { auth, headers })).status, 200);
  assertOk(await post("/auth/logout", {}, { auth }));
  assert.equal((await post("/mcp", list, { auth, headers })).status, 401);
});

for (const [mode, version, path] of [["legacy", protocolVersion, "/mcp"], ["auto", "2026-07-28", "/api/mcp"]]) {
  test("MCP advertises only read-only log tools over " + version, async t => {
    const { auth } = await reader(t);
    const client = await connect(t, auth, mode, path);
    assert.equal(client.getNegotiatedProtocolVersion(), version);
    assert.ok(client.getServerCapabilities().tools);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), ["analyze_logs", "list_pipelines", "search_logs"]);
    assert.ok(tools.every(tool => tool.annotations.readOnlyHint === true));
    assert.deepEqual((await call(client, "list_pipelines")).pipelines, []);
    assert.equal((await get(path, { auth, headers })).status, 405);
  });
}

test("MCP rejects invalid parameters and keeps caller identity out of tool inputs", async t => {
  const { auth } = await reader(t);
  const client = await connect(t, auth);
  for (const args of [
    { limit: 101 }, { limit: 0 }, { limit: "1" }, { from: "2026-01-01" }, { cursor: "!" },
    { isAdmin: true }, { pipelineIds: ["foreign"] }, { pipelineId: { $ne: null } }, { filter: "broken==" },
  ]) {
    const result = await client.callTool({ name: "search_logs", arguments: args });
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
  }
  const invalid = await client.callTool({ name: "analyze_logs", arguments: {
    from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00Z", groupBy: "host", intervalMinutes: 1,
  } });
  assert.equal(invalid.isError, true);
});

test("MCP scopes pipeline discovery, paginated results and analytics to current grants", async t => {
  const { auth, id } = await reader(t);
  const client = await connect(t, auth);
  const allowed = "mcp-a-" + id;
  const hidden = "mcp-b-" + id;
  for (const pipelineName of [allowed, hidden]) {
    const seed = await post("/test-data", { pipelineName, logCount: 5 });
    if (seed.status === 403 && /disabled/i.test(seed.body.message)) return t.skip("Test data disabled");
    assertOk(seed);
  }

  assertOk(await patch("/users/" + id, { pipelineIds: [allowed] }));
  assert.deepEqual((await call(client, "list_pipelines")).pipelines, [{ id: allowed, name: allowed }]);
  assert.deepEqual((await call(client, "search_logs", { pipelineId: hidden })).items, []);
  const filtered = await call(client, "search_logs", { pipelineId: allowed, text: "Synthetic error" });
  assert.deepEqual(filtered.items.map(item => item.level.toLowerCase()), ["error"]);
  const query = { filter: "service==catalog", limit: 1 };
  const first = await call(client, "search_logs", query);
  assert.ok(first.nextCursor);
  const second = await call(client, "search_logs", { ...query, cursor: first.nextCursor });
  assert.equal(second.nextCursor, null);
  for (const page of [first, second]) {
    assert.equal(page.items.length, 1);
    const [item] = page.items;
    assert.equal(item.pipelineId, allowed);
    assert.equal(item.service, "catalog");
    assert.equal(item.raw, undefined);
    assert.equal(item.context?.requestId, undefined);
  }
  assert.notEqual(first.items[0].message, second.items[0].message);

  const range = {
    from: new Date(Date.now() - 3_600_000).toISOString(),
    to: new Date(Date.now() + 3_600_000).toISOString(),
    intervalMinutes: 60, groupBy: "pipelineId",
  };
  const stats = await call(client, "analyze_logs", range);
  assert.equal(stats.total, 5);
  assert.deepEqual(stats.groups, [{ label: allowed, count: 5 }]);

  assertOk(await patch("/users/" + id, { pipelineIds: [] }));
  assert.deepEqual((await call(client, "list_pipelines")).pipelines, []);
  assert.deepEqual((await call(client, "search_logs", { ...query, cursor: first.nextCursor })).items, []);
  assert.equal((await call(client, "analyze_logs", range)).total, 0);
});
