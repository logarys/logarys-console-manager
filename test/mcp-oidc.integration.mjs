import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { NestFactory } from "@nestjs/core";
import { MongoClient } from "mongodb";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { SignJWT, exportJWK, generateKeyPair } from "jose";

const uri = process.env.LOGARYS_QUERY_TEST_URI;
test("MCP alone accepts a mapped Keycloak access token and enforces the proxy policy", { skip: !uri }, async t => {
  const sub = randomUUID();
  const issuer = "https://sso.example.com/realms/chatgpt";
  const resource = "https://logs.example.com/api/mcp";
  const db = "test_mcp_" + randomUUID();
  const password = randomBytes(32).toString("hex");
  Object.assign(process.env, {
    ADMIN_INIT_ENABLED: "true", ADMIN_EMAIL: "admin@example.com", ADMIN_PASSWORD: password,
    JWT_SECRET: randomBytes(32).toString("hex"), MONGODB_URI: uri, MONGODB_DATABASE: db,
    LOGARYS_MCP_OIDC: JSON.stringify({ issuer, resource, clientId: "logs", scope: "logarys.read", users: { [sub]: ["orders"] } }),
  });
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const key = { ...await exportJWK(publicKey), kid: "test-key", use: "sig", alg: "RS256" };
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, options) =>
    String(input.url ?? input) === issuer + "/protocol/openid-connect/certs"
      ? Response.json({ keys: [key] }) : realFetch(input, options));
  const mongo = await MongoClient.connect(uri);
  const database = mongo.db(db);
  t.after(async () => { await database.dropDatabase(); await mongo.close(); });
  await database.collection("logs").insertMany(["orders", "hidden"].map(pipelineId =>
    ({ pipelineId, message: "Synthetic", timestamp: new Date(), level: "ERROR" })));
  const { AppModule } = await import("../dist/app.module.js");
  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  await app.listen(0, "127.0.0.1");
  t.after(() => app.close());
  const base = await app.getUrl();
  const endpoint = base + "/api/mcp";
  const post = (body, headers = {}, url = endpoint) => fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const deny = await post({});
  assert.equal(deny.status, 401);
  assert.match(deny.headers.get("www-authenticate"), /resource_metadata="https:\/\/logs.example.com\/api\/mcp\?resource_metadata=1"/);
  const doc = await (await fetch(endpoint + "?resource_metadata=1")).json();
  assert.deepEqual(doc, { resource, authorization_servers: [issuer], scopes_supported: ["logarys.read"], bearer_methods_supported: ["header"] });

  const login = await post({ email: process.env.ADMIN_EMAIL, password }, {}, base + "/auth/login");
  const local = (await login.json()).accessToken;
  assert.ok(local);
  const external = { "X-Logarys-Mcp-Oidc-Only": "1" };
  assert.equal((await post({}, { ...external, Authorization: "Bearer " + local })).status, 401);

  const jwt = await new SignJWT({ typ: "Bearer", azp: "logs", scope: "logarys.read" })
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setSubject(sub).setIssuer(issuer).setAudience(resource).setIssuedAt().setExpirationTime("2m").sign(privateKey);
  const headers = { ...external, Authorization: "Bearer " + jwt };
  assert.equal((await fetch(base + "/api/logs", { headers })).status, 401);
  assert.equal((await fetch(base + "/users", { headers })).status, 401);
  const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode: "auto" } });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers } }));
    const r = await client.callTool({ name: "search_logs", arguments: {} });
    assert.deepEqual(r.structuredContent.items.map(item => item.pipelineId), ["orders"]);
  } finally {
    await client.close();
  }
});
