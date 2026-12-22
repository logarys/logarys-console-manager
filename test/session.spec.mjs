import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { JwtService } from "../dist/auth/jwt.service.js";
test("no default JWT key and no invalid lifetime", () => {
  delete process.env.JWT_SECRET;
  assert.throws(() => new JwtService(), /JWT_SECRET/);
  process.env.JWT_SECRET = randomBytes(32).toString("hex");
  for (const ttl of ["0", "a", "1.5", "-1", "86401"]) {
    process.env.JWT_EXPIRES_IN_SECONDS = ttl;
    assert.throws(() => new JwtService(), /SECONDS/);
  }
  process.env.JWT_EXPIRES_IN_SECONDS = "3600";
  const jwt = new JwtService();
  const token = jwt.sign({sub:"test",email:"user@example.test",isAdmin:false,sid:"s"});
  assert.equal(jwt.verify(token).sid, "s");
  assert.throws(() => jwt.verify(token + ".extra"));
});
