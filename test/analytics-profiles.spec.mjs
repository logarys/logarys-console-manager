import assert from "node:assert/strict";
import test from "node:test";
import { validateProfile } from "../dist/users/analytics-profile.js";

const settings = {
  period: "7d", intervalMinutes: 0, groupBy: "service", hiddenLevels: ["DEBUG", "INFO"],
  text: "timeout", filter: "environment==production", pipelineId: "api", level: "",
  selectedGroups: ["missing", "others", "value:others", "value:gateway"],
};
const custom = { period: "custom", from: "2026-03-01T10:00:00Z", to: "2026-03-01T13:00:00Z", intervalMinutes: 1 };

test("analytics profiles preserve rolling windows, automatic granularity and all selections", () => {
  for (const period of ["1h", "6h", "24h", "7d", "30d", "90d"]) {
    const input = { name: " Weekly ", settings: { ...settings, period } };
    assert.deepEqual(validateProfile(input), { name: "Weekly", settings: input.settings });
  }
  const fixed = { name: "Incident", settings: { ...settings, ...custom } };
  assert.deepEqual(validateProfile(fixed), fixed);
});

test("analytics profiles reject malformed settings, injected fields and invalid ranges", () => {
  const bad = input => assert.throws(() => validateProfile(input), { status: 400 });
  for (const input of [
    null, {}, [], { name: "X" }, { name: null, settings }, { name: " ", settings },
    { name: "X".repeat(81), settings }, { name: "X", settings, id: "another-user" },
  ]) bad(input);

  for (const invalid of [
    { period: "constructor" }, { period: ["7d"] }, { period: "custom" }, { to: custom.to },
    { ...custom, from: custom.to }, { ...custom, to: "2026-03-01T09:00:00Z" },
    { ...custom, to: "2026-03-01T13:00:00.001Z" }, { ...custom, from: "not a date" },
    { ...custom, to: "2026-07-01T13:00:00Z", intervalMinutes: 0 },
    { groupBy: "context.secret" }, { intervalMinutes: 30 }, { intervalMinutes: 240 }, { intervalMinutes: "0" },
    { pipelineId: { $ne: null } }, { filter: null }, { level: undefined }, { text: "x".repeat(4097) },
    { hiddenLevels: "INFO" }, { hiddenLevels: ["INFO", "INFO"] }, { hiddenLevels: [null] },
    { hiddenLevels: Array.from({ length: 65 }, (_, i) => String(i)) }, { query: {} },
    { selectedGroups: [null] }, { selectedGroups: ["api"] }, { selectedGroups: ["missing", "missing"] },
    { selectedGroups: ["value:" + "x".repeat(515)] },
    { selectedGroups: Array.from({ length: 12 }, (_, i) => "value:" + i) },
  ]) bad({ name: "Weekly", settings: { ...settings, ...invalid } });
});
