import assert from "node:assert/strict";
import test from "node:test";
import { assertOk, createRegularUser, del, get, getRegularToken, login, post, put } from "./http-client.mjs";

const path = "/users/me/analytics-profiles";
const input = {
  name: "Alerts",
  settings: {
    period: "7d", intervalMinutes: 60, groupBy: "service", hiddenLevels: ["DEBUG"],
    text: "", filter: "level==error", pipelineId: "", level: "",
    selectedGroups: ["value:gateway", "missing"],
  },
};

test("analytics profiles persist across sessions and remain private to their owner", async t => {
  assert.equal((await get(path, { auth: false })).status, 401);
  const user = await createRegularUser("analytics");
  t.after(() => del("/users/" + user.id));
  const owner = { auth: await getRegularToken(user) };
  assert.deepEqual((await get(path, owner)).body, { profiles: [] });
  const created = await post(path, input, owner);
  assertOk(created);
  const { id } = created.body;
  assert.equal(typeof id, "string");
  assert.deepEqual(created.body, { ...input, id });
  const url = path + "/" + id;
  const secondSession = { auth: (await login(user.email, user.password)).body.accessToken };
  assert.deepEqual((await get(path, secondSession)).body, { profiles: [created.body] });
  assert.equal((await get("/users/me", owner)).body.analyticsProfiles, undefined);
  assert.equal((await get("/users")).body.find(u => u.id === user.id).analyticsProfiles, undefined);
  assert.equal((await put(url, input)).status, 404);
  assert.equal((await del(url)).status, 404);
  const edited = { name: "Alerts by host", settings: { ...input.settings, groupBy: "host" } };
  assert.deepEqual((await put(url, edited, secondSession)).body, { ...edited, id });
  assert.deepEqual((await get(path, owner)).body, { profiles: [{ ...edited, id }] });
  assert.deepEqual((await del(url, owner)).body, { deleted: true });
  assert.equal((await del(url, owner)).status, 404);
  assert.deepEqual((await get(path, secondSession)).body, { profiles: [] });
});

test("profile writes enforce field restrictions, unique names and quota under concurrency", async t => {
  const user = await createRegularUser("analytics");
  t.after(() => del("/users/" + user.id));
  const owner = { auth: await getRegularToken(user) };
  const save = filter => post(path, { ...input, settings: { ...input.settings, filter } }, owner);
  assert.equal((await save("error==critical")).status, 400);
  assert.equal((await save("context.requestId==abc")).status, 403);
  const pair = await Promise.all([post(path, input, owner), post(path, input, owner)]);
  assert.deepEqual(pair.map(r => r.status).sort(), [201, 409]);
  const id = pair.find(r => r.ok).body.id;
  const writes = await Promise.all(Array.from({ length: 25 }, (_, i) =>
    post(path, { ...input, name: "Profile " + i }, owner)));
  assert.equal(writes.filter(r => r.status === 201).length, 24);
  assert.equal(writes.filter(r => r.status === 409).length, 1);
  const name = writes.find(r => r.ok).body.name;
  assert.equal((await put(path + "/" + id, { ...input, name }, owner)).status, 409);
  assert.equal((await get(path, owner)).body.profiles.length, 25);
});
