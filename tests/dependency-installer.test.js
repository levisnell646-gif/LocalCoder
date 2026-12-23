const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { runNpmInstall } = require("../src/permissions/dependency-installer");

test("dependency installation uses a fixed npm install command in the selected directory", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-install-"));
  let observed;
  const spawnImpl = (program, args, options) => {
    observed = { program, args, options };
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    process.nextTick(() => { child.stdout.write("installed"); child.emit("close", 0); });
    child.kill = () => {};
    return child;
  };
  try {
    const result = await runNpmInstall({ root, platform: "linux", spawnImpl });
    assert.equal(observed.program, "npm");
    assert.deepEqual(observed.args, ["install"]);
    assert.equal(observed.options.cwd, root);
    assert.equal(observed.options.shell, false);
    assert.equal(result.code, 0);
    assert.match(result.output, /installed/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("dependency installation rejects missing workspace paths before spawning", async () => {
  let spawned = false;
  await assert.rejects(runNpmInstall({ root: "", spawnImpl: () => { spawned = true; } }), /project directory/);
  assert.equal(spawned, false);
});
