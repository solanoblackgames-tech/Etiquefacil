import assert from "node:assert/strict";
import test from "node:test";
import { buildRuntimeConfig } from "../src/config.js";

test("buildRuntimeConfig requires Postgres and a strong session secret in production", () => {
  assert.throws(
    () =>
      buildRuntimeConfig({
        NODE_ENV: "production",
        DATABASE_URL: "",
        SESSION_SECRET: ""
      }),
    /DATABASE_URL/
  );

  assert.throws(
    () =>
      buildRuntimeConfig({
        NODE_ENV: "production",
        DATABASE_URL: "postgres://example",
        SESSION_SECRET: "short"
      }),
    /SESSION_SECRET/
  );
});

test("buildRuntimeConfig reads globalview settings", () => {
  const defaults = buildRuntimeConfig({});
  assert.equal(defaults.globalviewUrl, "");
  assert.equal(defaults.globalviewKey, "");
  assert.deepEqual(defaults.globalviewTenantIds, ["6965ee24-6106-4d8e-a3a4-2273d51b2cd1"]);

  const custom = buildRuntimeConfig({
    GLOBALVIEW_URL: "https://gv",
    GLOBALVIEW_INGEST_KEY: "k",
    GLOBALVIEW_TENANT_IDS: " a, b ,,"
  });
  assert.equal(custom.globalviewUrl, "https://gv");
  assert.equal(custom.globalviewKey, "k");
  assert.deepEqual(custom.globalviewTenantIds, ["a", "b"]);
});

test("buildRuntimeConfig keeps local development defaults", () => {
  const config = buildRuntimeConfig({});

  assert.equal(config.port, 3000);
  assert.equal(config.downloadMode, "local");
  assert.equal(config.nodeEnv, "development");
  assert.equal(config.cookieSecure, false);
});

test("buildRuntimeConfig uses browser downloads and secure cookies in production", () => {
  const config = buildRuntimeConfig({
    NODE_ENV: "production",
    DATABASE_URL: "postgres://example",
    SESSION_SECRET: "a".repeat(48)
  });

  assert.equal(config.downloadMode, "browser");
  assert.equal(config.cookieSecure, true);
  assert.equal(config.trustProxy, 1);
});
