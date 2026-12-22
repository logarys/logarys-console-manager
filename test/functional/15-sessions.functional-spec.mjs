import test from "node:test";
import assert from "node:assert/strict";
import { get, post, patch, createRegularUser, login } from "./http-client.mjs";

test("logout revokes only the current session, password reset revokes the others", async () => {
  const u = await createRegularUser("session");
  const signIn = async () => (await login(u.email, u.password)).body.accessToken;
  const a = await signIn(), b = await signIn();
  assert.equal((await post("/auth/logout", {}, { auth:a })).status, 201);
  assert.equal((await get("/users/me", { auth:a })).status, 401);
  assert.equal((await get("/users/me", { auth:b })).status, 200);
  assert.equal((await patch("/users/me", {password:u.password+"new"}, { auth:b })).status, 200);
  assert.equal((await get("/users/me", { auth:b })).status, 401);
});
test("browser sessions are HttpOnly and require the UI header", async () => {
  const u = await createRegularUser("browser");
  const url = process.env.LOGARYS_CONSOLE_URL ?? "http://localhost:3000";
  const headers = {"Content-Type":"application/json","X-Logarys-UI":"1"};
  const r = await fetch(url+"/auth/session", {method:"POST", headers, body:JSON.stringify(u)});
  assert.equal(r.status, 201);
  assert.equal((await r.json()).accessToken, undefined);
  const set = r.headers.get("set-cookie");
  assert.ok(set.includes("HttpOnly") && set.includes("SameSite=Strict"));
  const cookie = set.split(";")[0];
  assert.equal((await fetch(url+"/users/me",{headers:{cookie}})).status,401);
  const opts = {headers:{...headers,cookie}};
  assert.equal((await fetch(url+"/users/me",opts)).status,200);
  assert.equal((await fetch(url+"/auth/logout",{...opts,method:"POST",body:"{}"})).status,201);
  assert.equal((await fetch(url+"/users/me",opts)).status,401);
});
test("regular readers cannot grant access, discover pipeline names or install adapters", async () => {
  const u = await createRegularUser("scope");
  const auth = (await login(u.email, u.password)).body.accessToken;
  const id = "test-scope-" + u.id;
  assert.equal((await post("/pipelines", {id})).status,400);
  assert.equal((await post("/pipelines", {id, security:{mode:"none"}})).status,201);
  assert.equal((await patch("/users/me",{pipelineIds:[id],isAdmin:true},{auth})).body.isAdmin,false);
  assert.equal((await get("/pipelines/"+id,{auth})).status,404);
  assert.deepEqual((await get("/pipelines",{auth})).body,[]);
  assert.equal((await patch("/users/"+u.id,{pipelineIds:[id]})).status,200);
  assert.deepEqual((await get("/pipelines",{auth})).body.map(p=>p.id),[id]);
  assert.equal((await post("/query-adapters/install",{}, {auth})).status,403);
  assert.equal((await post("/query-adapters/install",{})).status,410);
});
