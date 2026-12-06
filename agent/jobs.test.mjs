import test from "node:test";
import assert from "node:assert/strict";
import { validRepo, runJob } from "./jobs.mjs";

test("only plain public github repos are cloned", () => {
  assert.equal(validRepo("https://github.com/ethereum/go-ethereum"), true);
  assert.equal(validRepo("https://github.com/a/b.git"), true);
  for (const bad of ["git@github.com:a/b", "file:///etc/passwd", "https://evil.com/a/b", "https://user:pw@github.com/a/b", "https://github.com/a/b; rm -rf /", "https://github.com/a", 42, undefined]) {
    assert.equal(validRepo(bad), false, String(bad));
  }
});

test("a bad request is refused before anything runs", async () => {
  assert.equal((await runJob({ kind: "audit", repo: "file:///etc" })).ok, false);
  assert.equal((await runJob({ kind: "nope", repo: "https://github.com/a/b" })).ok, false);
});

test("a cloned repo is set up with its own package manager, scripts off, and a non-JS repo gets nothing", async () => {
  const { installCommand } = await import("./jobs.mjs");
  assert.deepEqual(installCommand(["package.json", "pnpm-lock.yaml"]), ["pnpm", ["install", "--frozen-lockfile", "--ignore-scripts"]]);
  assert.deepEqual(installCommand(["package-lock.json"])[1], ["ci", "--ignore-scripts"]);
  assert.equal(installCommand(["Cargo.toml"]), null);
});
