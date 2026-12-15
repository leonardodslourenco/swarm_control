import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const PUBLIC_DIR = path.resolve(process.cwd(), "dashboard", "public");

test("D-05: index.html has all required IDs and zero external CDN dependencies", () => {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, "index.html"), "utf8");

  // Must not load external scripts or stylesheets from CDNs
  assert.equal(/https?:\/\/(cdn\.|unpkg\.|cdnjs\.|fonts\.googleapis)/i.test(html), false);
  assert.match(html, /styles\.css/);
  assert.match(html, /app\.js/);

  const requiredIds = [
    "omniroute-status",
    "btn-omni-start",
    "btn-omni-stop",
    "omniroute-combos",
    "project-list",
    "btn-register-project",
    "btn-create-project",
    "tasks-container",
    "btn-dry-run",
    "btn-run-wave",
    "btn-run-all",
    "btn-run-tests",
    "btn-open-terminal",
    "architect-form",
    "arch-goal",
    "arch-stack",
    "arch-constraints",
    "arch-test-cmd",
    "btn-generate-context",
    "editor-spec",
    "editor-contracts",
    "editor-tasks",
    "btn-save-blackboard",
    "btn-commit-blackboard",
    "handoffs-container",
    "live-logs",
  ];

  for (const id of requiredIds) {
    assert.ok(
      html.includes(`id="${id}"`) || html.includes(`id='${id}'`),
      `Falta o elemento obrigatório #${id} em index.html`
    );
  }
});

test("D-05: styles.css has non-trivial styling rules", () => {
  const css = fs.readFileSync(path.join(PUBLIC_DIR, "styles.css"), "utf8");
  assert.ok(css.length > 400, "styles.css deve conter estilos completos");
});

test("D-05: app.js is syntactically valid JS and uses API + EventSource", () => {
  const appPath = path.join(PUBLIC_DIR, "app.js");
  const check = spawnSync(process.execPath, ["--check", appPath], { encoding: "utf8" });
  assert.equal(check.status, 0, `Erro de sintaxe em app.js: ${check.stderr}`);

  const js = fs.readFileSync(appPath, "utf8");
  assert.match(js, /\/api\/omniroute\/status/);
  assert.match(js, /\/api\/projects/);
  assert.match(js, /\/api\/blackboard/);
  assert.match(js, /\/api\/actions\/generate-context/);
  assert.match(js, /EventSource/);
});
