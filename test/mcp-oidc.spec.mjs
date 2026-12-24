import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { McpOidcService } from "../dist/auth/mcp-oidc.service.js";

const subject = "71c5d365-ffbc-49c0-b1be-b11ef57d9c0d";
const reader = { isAdmin: false, pipelineIds: ["orders"] };
const config = {
  issuer: "https://sso.example.com/realms/chatgpt",
  resource: "https://logs.example.com/api/mcp",
  clientId: "logarys-mcp",
  scope: "logarys.read",
  users: { [subject]: reader.pipelineIds },
};

function isolateConfig(t) {
  const previous = process.env.LOGARYS_MCP_OIDC;
  t.after(() => {
    if (previous === undefined) delete process.env.LOGARYS_MCP_OIDC;
    else process.env.LOGARYS_MCP_OIDC = previous;
  });
  delete process.env.LOGARYS_MCP_OIDC;
}

test("MCP OIDC is opt-in and fails closed on invalid configuration", t => {
  isolateConfig(t);
  assert.equal(new McpOidcService().enabled, false);
  for (const raw of [
    "{",
    JSON.stringify({ ...config, issuer: "http://sso.example.com/realms/chatgpt" }),
    JSON.stringify({ ...config, resource: "http://logs.example.com/api/mcp" }),
    JSON.stringify({ ...config, users: undefined }),
    JSON.stringify({ ...config, users: { [subject]: "orders" } }),
  ]) {
    process.env.LOGARYS_MCP_OIDC = raw;
    assert.throws(() => new McpOidcService());
  }
});

test("MCP OIDC verifies Keycloak access tokens using only the configured issuer's keys", async t => {
  isolateConfig(t);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const key = { ...await exportJWK(publicKey), kid: "realm-key", use: "sig", alg: "RS256" };
  const fetchKeys = t.mock.method(globalThis, "fetch", async input => {
    assert.equal(String(input.url ?? input), config.issuer + "/protocol/openid-connect/certs");
    return Response.json({ keys: [key] });
  });
  process.env.LOGARYS_MCP_OIDC = JSON.stringify(config);
  const service = new McpOidcService();
  assert.equal(service.enabled, true);

  const now = Math.floor(Date.now() / 1000);
  const claims = {
    typ: "Bearer", iss: config.issuer, aud: config.resource, azp: config.clientId,
    iat: now - 10, exp: now + 300, sub: subject, scope: "openid logarys.read profile",
    isAdmin: true, pipelineIds: ["other"],
  };
  function sign(overrides, signingKey = privateKey, alg = "RS256") {
    return new SignJWT({ ...claims, ...overrides })
      .setProtectedHeader({ alg, kid: key.kid, typ: "JWT" })
      .sign(signingKey);
  }

  assert.deepEqual(await service.verify(await sign({})), reader);
  assert.deepEqual(await service.verify(await sign({ aud: ["account", config.resource] })), reader);
  assert.ok(fetchKeys.mock.callCount() > 0);

  const unrelated = await generateKeyPair("RS256");
  await assert.rejects(service.verify(await sign({}, unrelated.privateKey)), "wrong signing key");
  await assert.rejects(service.verify(await sign({}, randomBytes(32), "HS256")), "unexpected algorithm");
  for (const [label, overrides] of [
    ["other realm", { iss: "https://sso.example.com/realms/other" }],
    ["other audience", { aud: ["account", config.clientId] }],
    ["other client", { azp: "other-mcp" }],
    ["expired", { iat: now - 900, exp: now - 600 }],
    ["missing expiration", { exp: undefined }],
    ["future validity", { nbf: now + 180 }],
    ["scope prefix only", { scope: "openid logarys.read.extra" }],
    ["missing scope", { scope: undefined }],
    ["unknown subject", { sub: "2a2eb508-a0c9-47ed-b51b-6e8fe9fcfaff", email: "reader@example.com" }],
    ["inherited object key", { sub: "constructor" }],
    ["ID token", { typ: "ID" }],
  ]) {
    await assert.rejects(service.verify(await sign(overrides)), label);
  }
});
