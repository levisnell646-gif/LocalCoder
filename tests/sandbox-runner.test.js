const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const {
  SandboxRunner, LIMITS, validatePinnedImage, validateLocalDockerEndpoint, validateProposedPath, normalizeInputSequence,
  normalizeAssertions, evaluateAssertions, createSanitizedSnapshot, buildDockerRunArgs, assertSameFileIdentity, normalizeAcceptanceOracle
} = require("../src/agent/sandbox-runner");
const { ToolExecutor } = require("../src/agent/tool-executor");

const IMAGE = "registry.example/localcoder-node@sha256:" + "a".repeat(64);

function makeTestOracle(assertions) {
  if (!Array.isArray(assertions) || assertions.length === 0) return null;
  const applicationAssertions = assertions.map((item, index) => {
    const value = String(item.value);
    const originalRequest = "The test task explicitly requires " + value;
    const sourceStart = originalRequest.indexOf(value);
    return {
      id: "APP-" + (index + 1), criterionId: "AC-TEST", type: item.type, value: item.value,
      provenance: "original-user-request", sourceStart, sourceEnd: sourceStart + value.length
    };
  });
  const expectedText = applicationAssertions.map(item => String(item.value)).filter(Boolean).join(" and ");
  const originalRequest = "The test task explicitly requires " + expectedText;
  for (const item of applicationAssertions) {
    item.sourceStart = originalRequest.indexOf(String(item.value));
    item.sourceEnd = item.sourceStart + String(item.value).length;
  }
  const payload = {
    version: 1, originalRequest,
    canonicalObjective: "Verify the explicit observable behavior requested by the test.",
    criteria: [{
      id: "AC-TEST", description: "The task's explicit observable behavior.",
      verification: "Compare expected output with the completed application run.",
      provenance: "original-user-request"
    }],
    applicationAssertions
  };
  return {
    ...payload,
    digest: crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex"),
    selectedAssertionIds: applicationAssertions.map(item => item.id)
  };
}
function runScenario(runner, options) {
  return runner.run({
    ...options,
    acceptanceOracle: options.acceptanceOracle === undefined
      ? makeTestOracle(options.assertions || [])
      : options.acceptanceOracle
  });
}

function fakeDocker({ image = IMAGE, platform = "linux", dockerHost = "unix:///var/run/docker.sock", digests, volumes = null, hang = false, exitCode = 0, outputBeforeHang = "", onRunStart, stdinError = false } = {}) {
  const calls = [];
  const runningContainers = new Map();
  let receivedInput = "";
  const spawnImpl = (program, args, options = {}) => {
    const rawArgs = [...args];
    if (args[0] === "--host") args = args.slice(2);
    calls.push({ program, args: [...args], rawArgs, env: options.env });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = signal => {
      child.finish?.(null, signal || "SIGTERM");
    };
    child.finish = (code, signal = null, out = "", err = "") => {
      child.stdout.end(out);
      child.stderr.end(err);
      setImmediate(() => child.emit("close", code, signal));
    };

    if (args[0] === "context" && args[1] === "inspect") {
      setImmediate(() => child.finish(0, null, JSON.stringify([{ Endpoints: { docker: { Host: dockerHost } } }])));
    } else if (args[0] === "info") {
      setImmediate(() => child.finish(0, null, platform + "\n"));
    } else if (args[0] === "image" && args[1] === "inspect") {
      if (args.includes("{{json .Config.Volumes}}")) {
        setImmediate(() => child.finish(0, null, JSON.stringify(volumes)));
      } else {
        const values = digests === undefined ? [image] : digests;
        setImmediate(() => child.finish(0, null, JSON.stringify(values)));
      }
    } else if (args[0] === "run") {
      const nameIndex = args.indexOf("--name");
      const containerName = nameIndex >= 0 ? args[nameIndex + 1] : null;
      if (containerName) runningContainers.set(containerName, child);
      const cidIndex = args.indexOf("--cidfile");
      const cidPath = args[cidIndex + 1];
      const cidReady = fs.writeFile(cidPath, "b".repeat(64));
      child.stdin.on("data", chunk => { receivedInput += chunk.toString(); });
      if (outputBeforeHang) void cidReady.then(() => child.stdout.write(outputBeforeHang));
      if (typeof onRunStart === "function") onRunStart(child);
      if (stdinError) process.nextTick(() => {
        const error = new Error("simulated stdin EPIPE");
        error.code = "EPIPE";
        child.stdin.destroy(error);
      });
      child.stdin.on("end", () => {
        if (!hang) {
          cidReady.then(() => setImmediate(() => child.finish(exitCode, null, "app stdout\n", "app stderr\n")));
        }
      });
    } else if (args[0] === "stop" || args[0] === "rm") {
      const containerName = args[0] === "rm" ? args[args.indexOf("--force") + 1] : args.at(-1);
      setImmediate(() => {
        runningContainers.get(containerName)?.finish?.(137, "SIGTERM");
        runningContainers.delete(containerName);
        child.finish(0);
      });
    } else if (args[0] === "ps") {
      setImmediate(() => child.finish(0, null, ""));
    } else {
      setImmediate(() => child.finish(2, null, "", "unexpected docker command"));
    }
    return child;
  };
  return { spawnImpl, calls, readInput: () => receivedInput };
}

async function removeReadonlyTree(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => error.code === "ENOENT" ? [] : Promise.reject(error));
  for (const entry of entries) {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) await removeReadonlyTree(child);
    else if (entry.isFile()) await fs.chmod(child, 0o600).catch(() => {});
  }
  await fs.chmod(directory, 0o700).catch(() => {});
}

async function makeWorkspace() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-sandbox-test-"));
  await fs.mkdir(path.join(root, "src"));
  await fs.mkdir(path.join(root, "node_modules", "tiny"), { recursive: true });
  await fs.writeFile(path.join(root, "src", "app.js"), "process.stdout.write('ok');\n");
  await fs.writeFile(path.join(root, "node_modules", "tiny", "index.js"), "module.exports = 1;\n");
  await fs.writeFile(path.join(root, ".env"), "SECRET=do-not-copy\n");
  await fs.writeFile(path.join(root, "api_token.json"), "{\"token\":\"do-not-copy\"}\n");
  await fs.mkdir(path.join(root, ".git"));
  await fs.writeFile(path.join(root, ".git", "config"), "credential=do-not-copy\n");
  await fs.mkdir(path.join(root, "dist"), { recursive: true });
  await fs.writeFile(path.join(root, "dist", "compiled.js"), "module.exports = \"built\";\n");
  await fs.mkdir(path.join(root, "vendor"), { recursive: true });
  await fs.writeFile(path.join(root, "vendor", "runtime.js"), "module.exports = \"vendor\";\n");
  await fs.mkdir(path.join(root, ".next"), { recursive: true });
  await fs.writeFile(path.join(root, ".next", "BUILD_ID"), "build-id\n");
  await fs.writeFile(path.join(root, ".env.example"), "EXAMPLE=1\n");
  await fs.mkdir(path.join(root, "private_tokens"), { recursive: true });
  await fs.writeFile(path.join(root, "private_tokens", "data.txt"), "must-not-copy");
  return root;
}

test("only local Docker sockets, pipes and loopback TCP endpoints are accepted", () => {
  for (const endpoint of ["unix:///var/run/docker.sock", "npipe:////./pipe/docker_engine", "tcp://127.0.0.1:2375", "tcp://localhost:2375", "tcp://[::1]:2375"]) {
    assert.equal(validateLocalDockerEndpoint(endpoint), true, endpoint);
  }
  for (const endpoint of [
    "ssh://remote-host",
    "tcp://192.0.2.10:2375",
    "tcp://docker.example.com:2375",
    "npipe:////remote-host/pipe/docker_engine",
    "npipe:////build-host/pipe/docker_engine",
    "npipe://remote-host/pipe/docker_engine",
    "npipe:////./pipe/other-engine",
    "npipe:////./pipe/docker_engine/../remote",
    "",
    null
  ]) {
    assert.equal(validateLocalDockerEndpoint(endpoint), false, String(endpoint));
  }
});

test("workspace snapshot checks cancellation before traversing files", async () => {
  const root = await makeWorkspace();
  const destination = path.join(os.tmpdir(), "localcoder-cancelled-snapshot-" + crypto.randomUUID());
  const controller = new AbortController();
  controller.abort(new Error("cancelled by test"));
  try {
    await assert.rejects(
      createSanitizedSnapshot(root, destination, LIMITS, [], controller.signal),
      /cancelled by test/
    );
    await assert.rejects(fs.access(destination));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(destination, { recursive: true, force: true });
  }
});

test("runner rejects remote Docker contexts before image inspection", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ dockerHost: "ssh://remote-host" });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    await assert.rejects(runScenario(runner, { root, program: "node", args: ["app.js"], timeoutMs: 1000, approve: async () => true }), /active Docker endpoint to be local/);
    assert.equal(docker.calls.some(item => item.args[0] === "info"), false);
    assert.equal(docker.calls.some(item => item.args[0] === "image"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("a completed matching application without an explicit pre-code literal remains diagnostic only", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker();
  const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
  try {
    const result = await runScenario(runner, {
      root, program: "node", args: ["src/app.js"], timeoutMs: 1000,
      assertions: [{ type: "stdout_contains", value: "app stdout" }],
      acceptanceOracle: null,
      approve: async details => {
        assert.equal(details.acceptanceOracle, null);
        return true;
      }
    });
    assert.equal(result.processSucceeded, true);
    assert.equal(result.acceptanceVerified, false);
    assert.equal(result.acceptanceOracleDigest, null);
    assert.match(result.acceptanceFailure, /No matching pre-implementation application oracle/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("runner rejects tampered or mismatched pre-implementation application oracles", () => {
  const assertions = [{ type: "stdout_contains", value: "READY" }];
  const oracle = makeTestOracle(assertions);
  const accepted = normalizeAcceptanceOracle(oracle, assertions);
  assert.equal(accepted.digest, oracle.digest);
  assert.deepEqual(accepted.selectedAssertionIds, ["APP-1"]);
  assert.throws(() => normalizeAcceptanceOracle({ ...oracle, originalRequest: "different task" }, assertions), /digest does not match/);
  assert.throws(() => normalizeAcceptanceOracle(oracle, [{ type: "stdout_contains", value: "NOT READY" }]), /differs from its frozen/);
  const multiple = makeTestOracle([
    { type: "stdout_contains", value: "READY" },
    { type: "stderr_contains", value: "WARNING" }
  ]);
  const partial = normalizeAcceptanceOracle(multiple, [{ type: "stdout_contains", value: "READY" }]);
  assert.equal(partial.completeSelection, false);
  assert.ok(partial.selectionDigest);
  const partialResult = evaluateAssertions([{ type: "stdout_contains", value: "READY" }], {
    exitCode: 0, stdout: "READY", stderr: "", stdoutTruncated: false, stderrTruncated: false
  }, partial);
  assert.equal(partialResult.acceptanceVerified, false);
  assert.equal(partialResult.completeOracleSelection, false);
  assert.equal(partialResult.acceptanceSelectionDigest, partial.selectionDigest);
  assert.throws(() => normalizeAcceptanceOracle({ ...oracle, selectedAssertionIds: ["APP-UNKNOWN"] }, assertions), /differs from its frozen/);
});

test("matching output without a frozen oracle is diagnostic and never acceptance", () => {
  const assertions = [{ type: "stdout_contains", value: "READY" }];
  const result = evaluateAssertions(assertions, {
    exitCode: 0, stdout: "READY", stderr: "", stdoutTruncated: false, stderrTruncated: false
  });
  assert.equal(result.processSucceeded, true);
  assert.equal(result.acceptanceVerified, false);
  assert.equal(result.acceptanceOracleDigest, null);
  assert.match(result.reason, /No matching pre-implementation/);
});

test("concurrent scenarios keep their verified Docker endpoints isolated", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker();
  const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
  const endpointA = "unix:///var/run/docker-a.sock";
  const endpointB = "unix:///var/run/docker-b.sock";
  try {
    const results = await Promise.all([
      runner.inspectDocker(undefined, { dockerHost: endpointA }),
      runner.inspectDocker(undefined, { dockerHost: endpointB })
    ]);
    assert.deepEqual(results.sort(), [endpointA, endpointB].sort());
    const infoCalls = docker.calls.filter(call => call.args[0] === "info");
    assert.equal(infoCalls.length, 2);
    assert.deepEqual(infoCalls.map(call => call.rawArgs[1]).sort(), [endpointA, endpointB].sort());
    assert.equal(Object.hasOwn(runner, "dockerEndpoint"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("concurrent runs keep launch and cleanup pinned to their own captured endpoints", async () => {
  const roots = [await makeWorkspace(), await makeWorkspace()];
  const docker = fakeDocker();
  const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl, dockerHost: "unix:///var/run/docker-a.sock" });
  try {
    const runA = runScenario(runner, {
      root: roots[0], program: "node", args: ["src/app.js"], timeoutMs: 1000,
      assertions: [{ type: "stdout_contains", value: "app stdout" }],
      approve: async () => true
    });
    runner.dockerHost = "unix:///var/run/docker-b.sock";
    const runB = runScenario(runner, {
      root: roots[1], program: "node", args: ["src/app.js"], timeoutMs: 1000,
      assertions: [{ type: "stdout_contains", value: "app stdout" }],
      approve: async () => true
    });
    const results = await Promise.all([runA, runB]);
    assert.ok(results.every(result => result.passed));

    const launches = docker.calls.filter(call => call.args[0] === "run");
    assert.equal(launches.length, 2);
    const endpointByContainer = new Map();
    for (const launch of launches) {
      const containerName = launch.args[launch.args.indexOf("--name") + 1];
      endpointByContainer.set(containerName, launch.rawArgs[1]);
    }
    assert.deepEqual([...endpointByContainer.values()].sort(), [
      "unix:///var/run/docker-a.sock",
      "unix:///var/run/docker-b.sock"
    ].sort());

    const cleanups = docker.calls.filter(call => call.args[0] === "rm" || call.args[0] === "ps");
    assert.equal(cleanups.length, 8);
    for (const cleanup of cleanups) {
      const containerName = cleanup.args[0] === "rm"
        ? cleanup.args[cleanup.args.indexOf("--force") + 1]
        : cleanup.args.find(value => value.startsWith("name=^/")).slice("name=^/".length, -1);
      assert.equal(cleanup.rawArgs[1], endpointByContainer.get(containerName));
    }
  } finally {
    await Promise.all(roots.map(root => fs.rm(root, { recursive: true, force: true })));
  }
});

test("post-discovery Docker commands pin the verified local endpoint", async () => {
  const root = await makeWorkspace(), docker = fakeDocker();
  const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
  try {
    await runScenario(runner, { root, program: "node", args: ["src/app.js"], timeoutMs: 1000, approve: async () => true });
    const calls = docker.calls.filter(call => call.args[0] !== "context");
    assert.ok(calls.length >= 3);
    assert.ok(calls.every(call => call.rawArgs?.[0] === "--host" && call.rawArgs?.[1] === "unix:///var/run/docker.sock"));
    assert.ok(calls.every(call => call.env && !Object.hasOwn(call.env, "DOCKER_CONTEXT") && !Object.hasOwn(call.env, "DOCKER_HOST")));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("approval binds execution to frozen copies of arguments and staged files", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker();
  const args = ["src/app.js"];
  const staged = [{ path: "src/new.js", content: "module.exports = 42;\\n" }];
  let approved;
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    const pending = runScenario(runner, {
      root, program: "node", args, proposedFiles: staged, timeoutMs: 1000,
      assertions: [{ type: "stdout_contains", value: "app stdout" }],
      approve: async details => {
        approved = details;
        assert.equal(Object.isFrozen(details), true);
        assert.equal(Object.isFrozen(details.args), true);
        assert.equal(Object.isFrozen(details.snapshot), true);
        assert.equal(Object.isFrozen(details.snapshot.manifest), true);
        assert.equal(Object.isFrozen(details.snapshot.manifest[0]), true);
        return true;
      }
    });

    // Mutate caller-owned input immediately after run() reaches its first async boundary.
    args[0] = "mutated.js";
    staged[0].content = "module.exports = 99;\\n";
    staged.push({ path: "src/extra.js", content: "extra" });

    const result = await pending;
    assert.equal(result.passed, true);
    assert.deepEqual(approved.args, ["src/app.js"]);
    assert.deepEqual(result.command, ["node", "src/app.js"]);
    const runArgs = docker.calls.find(item => item.args[0] === "run").args;
    const entrypointIndex = runArgs.indexOf("--entrypoint");
    assert.ok(entrypointIndex > 0);
    assert.equal(runArgs[entrypointIndex + 1], "node");
    assert.equal(runArgs[entrypointIndex + 2], IMAGE);
    assert.deepEqual(runArgs.slice(entrypointIndex + 3), ["src/app.js"]);
    const stagedEntry = approved.snapshot.manifest.find(item => item.path === "src/new.js");
    assert.ok(stagedEntry);
    assert.equal(stagedEntry.sha256, crypto.createHash("sha256").update("module.exports = 42;\\n").digest("hex"));
    assert.equal(approved.snapshot.manifest.some(item => item.path === "src/extra.js"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("declined or cancelled snapshot approval never launches a container", async () => {
  const root = await makeWorkspace();
  const declined = fakeDocker();
  const controller = new AbortController();
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: declined.spawnImpl });
    await assert.rejects(
      runScenario(runner, { root, program: "node", args: ["src/app.js"], timeoutMs: 1000, approve: async () => false }),
      /did not approve this exact application snapshot/
    );
    assert.equal(declined.calls.some(call => call.args[0] === "run"), false);

    const cancelled = fakeDocker();
    const cancelRunner = new SandboxRunner({ image: IMAGE, spawnImpl: cancelled.spawnImpl });
    await assert.rejects(
      cancelRunner.run({
        root, program: "node", args: ["src/app.js"], timeoutMs: 1000, signal: controller.signal,
        approve: async () => { controller.abort(new Error("cancelled while approving")); return true; }
      }),
      /cancelled while approving/
    );
    assert.equal(cancelled.calls.some(call => call.args[0] === "run"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("SandboxRunner refuses execution without callable native approval", async () => {
  const root = await makeWorkspace(), docker = fakeDocker();
  const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
  try {
    await assert.rejects(runScenario(runner, { root, program: "node", args: ["app.js"], timeoutMs: 1000 }), /callable native per-scenario approval/);
    assert.equal(docker.calls.length, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("pinned image validation accepts only full sha256 references", () => {
  assert.equal(validatePinnedImage(IMAGE), IMAGE);
  for (const image of ["node:22", "node:22@sha256:abc", "https://example.com/image", "", null]) {
    assert.throws(() => validatePinnedImage(image), /pre-pulled image pinned/);
  }
});

test("staged proposal paths reject traversal, hidden configuration and secret paths", () => {
  for (const candidate of ["../escape.js", "src/../../outside.js", ".env", "src/.config", "src/api_token.json", "C:\\temp\\evil.js", "/tmp/absolute.js"]) {
    assert.throws(() => validateProposedPath(candidate), /relative paths|unsafe path segment/);
  }
  assert.deepEqual(validateProposedPath("src/new-file.js"), ["src", "new-file.js"]);
  assert.deepEqual(validateProposedPath("src\\new-file.js"), ["src", "new-file.js"]);
  for (const reserved of ["CON.txt", "PRN.md", "AUX.log", "NUL.dat", "COM1.js", "LPT9.txt"]) {
    assert.throws(() => validateProposedPath(reserved), /unsafe path segment/);
    assert.throws(() => validateProposedPath("src/" + reserved), /unsafe path segment/);
  }
  assert.throws(() => validateProposedPath(Array(18).fill("nested").join("/") + "/file.js"), /unsafe path segment/);
});

test("application expected-behavior assertions are bounded and deterministic", () => {
  const checks = normalizeAssertions([
    { type: "exit_code", value: 0 },
    { type: "stdout_contains", value: "ready" },
  ]);
  const evaluated = evaluateAssertions(checks, {
    exitCode: 0, stdout: "ready\n", stderr: "", stdoutTruncated: false, stderrTruncated: false
  }, makeTestOracle(checks));
  assert.equal(evaluated.acceptanceVerified, true);
  assert.equal(evaluated.assertionResults.length, 2);
  assert.throws(() => normalizeAssertions([{ type: "exec", value: 0 }]), /Invalid application assertion/);
  assert.throws(() => normalizeAssertions([{ type: "stdout_equals", value: "x".repeat(8193) }]), /NUL-free string/);
  assert.throws(() => normalizeAssertions([{ type: "stdout_contains", value: "bad\0value" }]), /NUL-free string/);
  assert.throws(() => normalizeAssertions([{ type: "stdout_contains", value: "" }]), /non-empty expected string/);
  assert.throws(() => normalizeAssertions([{ type: "stderr_contains", value: "" }]), /non-empty expected string/);
  assert.throws(() => normalizeAssertions([
    { type: "exit_code", value: 0 },
    { type: "exit_code", value: 2 }
  ]), /contradictory exit codes/);
  assert.equal(evaluateAssertions([], { exitCode: 0, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false }).acceptanceVerified, false);
  assert.equal(evaluateAssertions(checks, { exitCode: 0, stdout: "still waiting", stderr: "", stdoutTruncated: false, stderrTruncated: false }).acceptanceVerified, false);
  assert.equal(evaluateAssertions(checks, { exitCode: 0, stdout: "ready\n", stderr: "", stdoutTruncated: true, stderrTruncated: false }).acceptanceVerified, false);
  for (const failure of [
    { timedOut: true, cancelled: false, exitCode: 0, signal: null },
    { timedOut: false, cancelled: true, exitCode: 0, signal: null },
    { timedOut: false, cancelled: false, exitCode: 2, signal: null },
    { timedOut: false, cancelled: false, exitCode: null, signal: "SIGTERM" }
  ]) {
    const failed = evaluateAssertions(checks, {
      ...failure, stdout: "ready\\n", stderr: "", stdoutTruncated: false, stderrTruncated: false
    }, makeTestOracle(checks));
    assert.equal(failed.processSucceeded, false);
    assert.equal(failed.acceptanceVerified, false);
  }
  const exitOnly = evaluateAssertions([{ type: "exit_code", value: 0 }], {
    exitCode: 0, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false
  }, makeTestOracle([{ type: "exit_code", value: 0 }]));
  assert.equal(exitOnly.processSucceeded, true);
  assert.equal(exitOnly.acceptanceVerified, false);
  assert.match(exitOnly.reason, /Exit-code assertions alone/);
});

test("input sequences are ordered, bounded and preserve text literally", () => {
  assert.deepEqual(normalizeInputSequence([{ delayMs: 0, text: "first\n" }, { delayMs: 10, text: "second\n" }], 1000), [
    { delayMs: 0, text: "first\n" }, { delayMs: 10, text: "second\n" }
  ]);
  assert.throws(() => normalizeInputSequence([{ delayMs: 10, text: "later" }, { delayMs: 0, text: "earlier" }], 1000), /Invalid inputSequence/);
  assert.throws(() => normalizeInputSequence([{ delayMs: 1000, text: "late" }], 1000), /Invalid inputSequence/);
  assert.throws(() => normalizeInputSequence([{ delayMs: 0, text: "x".repeat(LIMITS.maxInputBytes + 1) }], 1000), /stdin input exceeds/);
});

test("Docker run flags require isolated, read-only, non-root, bounded execution", () => {
  const args = buildDockerRunArgs({
    image: IMAGE, snapshot: "/tmp/workspace", containerName: "localcoder-test",
    cidfile: "/tmp/container-id", program: "node", args: ["app.js", "--mode", "test"]
  });
  for (const required of [
    "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true", "--pids-limit=64", "--memory=512m",
    "--memory-swap=512m", "--cpus=1", "--user", "65532:65532",
    "--workdir", "/workspace", "--mount", "type=bind,source=/tmp/workspace,target=/workspace,readonly",
    "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m"
  ]) assert.ok(args.includes(required), "missing Docker restriction: " + required);
  assert.equal(args.includes("--privileged"), false);
  assert.equal(args.includes("--network=host"), false);
  assert.equal(args.includes("/var/run/docker.sock"), false);
});

test("snapshot file identity checks reject path replacement and unverifiable inode values", async () => {
  const root = await makeWorkspace();
  const outside = path.join(os.tmpdir(), "localcoder-outside-identity-" + crypto.randomUUID());
  const destination = path.join(os.tmpdir(), "localcoder-identity-snapshot-" + crypto.randomUUID());
  const originalOpen = fs.open;
  let intercepted = false;
  await fs.writeFile(outside, "outside file must not be copied");
  const openDifferentFile = async (_filename, flags) => {
    intercepted = true;
    return originalOpen(outside, flags);
  };
  try {
    await assert.rejects(
      createSanitizedSnapshot(root, destination, LIMITS, [], undefined, openDifferentFile),
      /file identity changed/
    );
    assert.equal(intercepted, true);
  } finally {
    await removeReadonlyTree(destination);
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { force: true });
    await fs.rm(destination, { recursive: true, force: true });
  }

  const identity = { dev: 1n, ino: 2n };
  assert.doesNotThrow(() => assertSameFileIdentity(identity, { dev: 1n, ino: 2n }, "same-file"));
  assert.throws(() => assertSameFileIdentity(identity, { dev: 1n, ino: 3n }, "replaced-file"), /file identity changed/);
  assert.throws(() => assertSameFileIdentity(identity, { dev: 2n, ino: 2n }, "replaced-volume"), /file identity changed/);
  assert.throws(() => assertSameFileIdentity(identity, { dev: 1n, ino: 0n }, "unknown-inode"), /cannot prove a stable file identity/);
});

test("snapshot skips secrets, hidden data and symlinks but includes source and dependencies", async () => {
  const root = await makeWorkspace();
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-outside-"));
  const snapshotParent = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-snapshot-"));
  const snapshot = path.join(snapshotParent, "workspace");
  try {
    await fs.writeFile(path.join(outside, "outside.txt"), "outside");
    try { await fs.symlink(outside, path.join(root, "escape"), "dir"); } catch {}
    const result = await createSanitizedSnapshot(root, snapshot);
    assert.ok(result.files >= 2);
    assert.ok(result.skippedSensitive >= 1);
    const copied = await fs.readFile(path.join(snapshot, "src", "app.js"), "utf8");
    assert.match(copied, /process.stdout/);
    assert.equal(await fs.readFile(path.join(snapshot, "node_modules", "tiny", "index.js"), "utf8"), "module.exports = 1;\n");
    assert.equal(await fs.readFile(path.join(snapshot, "dist", "compiled.js"), "utf8"), "module.exports = \"built\";\n");
    assert.equal(await fs.readFile(path.join(snapshot, "vendor", "runtime.js"), "utf8"), "module.exports = \"vendor\";\n");
    assert.equal(await fs.readFile(path.join(snapshot, ".next", "BUILD_ID"), "utf8"), "build-id\n");
    await assert.rejects(fs.access(path.join(snapshot, ".env.example")));
    await assert.rejects(fs.access(path.join(snapshot, ".env")));
    await assert.rejects(fs.access(path.join(snapshot, "api_token.json")));
    await assert.rejects(fs.access(path.join(snapshot, "private_tokens")));
    await assert.rejects(fs.access(path.join(snapshot, ".git")));
    await assert.rejects(fs.access(path.join(snapshot, "escape")));
    assert.equal((await fs.stat(snapshot)).mode & 0o222, 0);
    assert.equal((await fs.stat(path.join(snapshot, "src", "app.js"))).mode & 0o222, 0);
  } finally {
    await removeReadonlyTree(snapshotParent).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
    await fs.rm(snapshotParent, { recursive: true, force: true });
  }
});

test("staged slash aliases create one canonical manifest entry with final bytes and mode", async () => {
  const root = await makeWorkspace();
  const destination = path.join(os.tmpdir(), "localcoder-canonical-overlay-" + crypto.randomUUID());
  const proposal = "module.exports = { value: 42 };\n";
  try {
    const snapshot = await createSanitizedSnapshot(root, destination, LIMITS, [
      { path: "src\\app.js", content: proposal }
    ]);
    assert.deepEqual(snapshot.proposedFiles, ["src/app.js"]);
    const matching = snapshot.manifest.filter(item => item.path === "src/app.js");
    assert.equal(matching.length, 1);
    assert.equal(matching[0].sha256, crypto.createHash("sha256").update(proposal).digest("hex"));
    assert.equal(matching[0].bytes, Buffer.byteLength(proposal));
    assert.equal(typeof matching[0].mode, "number");
    assert.equal(await fs.readFile(path.join(destination, "src", "app.js"), "utf8"), proposal);
  } finally {
    await removeReadonlyTree(destination);
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(destination, { recursive: true, force: true });
  }
});

test("duplicate and aliased proposal overlays fail before the first staged write", async () => {
  const root = await makeWorkspace();
  const destination = path.join(os.tmpdir(), "localcoder-duplicate-overlay-" + crypto.randomUUID());
  try {
    await assert.rejects(createSanitizedSnapshot(root, destination, LIMITS, [
      { path: "src/alias.js", content: "module.exports = 1;" },
      { path: "src\\alias.js", content: "module.exports = 2;" }
    ]), /duplicate or aliased overlays/);
    await assert.rejects(fs.access(path.join(destination, "src", "alias.js")));
  } finally {
    await removeReadonlyTree(destination);
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(destination, { recursive: true, force: true });
  }
});

test("snapshot rejects directory-heavy workspaces before creating an unbounded tree", async () => {
  const root = await makeWorkspace();
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "localcoder-directory-limit-"));
  const destination = path.join(parent, "snapshot");
  try {
    await fs.mkdir(path.join(root, "one", "two", "three"), { recursive: true });
    await assert.rejects(createSanitizedSnapshot(root, destination, { ...LIMITS, maxDirectories: 2 }), /directory limit/);
  } finally {
    await removeReadonlyTree(parent).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("runner requires expected behavior assertions in addition to process success", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker();
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    const assertions = [
      { type: "exit_code", value: 0 },
      { type: "stdout_contains", value: "app stdout\n" },
      { type: "stderr_contains", value: "app stderr\n" }
    ];
    const result = await runScenario(runner, {
      root, program: "node", args: ["src/app.js"],
      inputSequence: [{ delayMs: 0, text: "name\n" }, { delayMs: 0, text: "quit\n" }],
      assertions,
      proposedFiles: [{ path: "src/new-feature.js", content: "module.exports = 42;\n" }],
      timeoutMs: 30000,
      approve: async details => {
        assert.deepEqual(details.assertions, assertions);
        assert.equal(typeof details.assertionDigest, "string");
        return true;
      }
    });
    assert.equal(result.sandboxed, true);
    assert.equal(result.isolation, "docker-linux-container");
    assert.equal(result.networkDisabled, true);
    assert.equal(result.workspaceReadOnly, true);
    assert.equal(result.exitCode, 0);
    assert.equal(result.processSucceeded, true);
    assert.equal(result.acceptanceVerified, true);
    assert.equal(result.assertionResults.length, 3);
    assert.equal(result.passed, true);
    assert.equal(result.stdout, "app stdout\n");
    assert.equal(result.stderr, "app stderr\n");
    assert.equal(docker.readInput(), "name\nquit\n");
    assert.deepEqual(result.snapshot.proposedFiles, ["src/new-feature.js"]);
    await assert.rejects(fs.access(path.join(root, "src", "new-feature.js")));
    assert.equal(docker.calls.filter(item => item.args[0] === "run").length, 1);
    const runArgs = docker.calls.find(item => item.args[0] === "run").args;
    assert.ok(runArgs.includes("--pull=never"));
    assert.ok(runArgs.includes("--network=none"));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("a zero exit without behavior assertions is not application acceptance", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker();
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    const result = await runScenario(runner, { root, program: "node", args: ["src/app.js"], timeoutMs: 1000, approve: async () => true });
    assert.equal(result.exitCode, 0);
    assert.equal(result.processSucceeded, true);
    assert.equal(result.acceptanceVerified, false);
    assert.equal(result.passed, false);
    assert.match(result.acceptanceFailure, /process exit status alone/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("runner refuses non-Linux Docker engines before image inspection or execution", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ platform: "windows" });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    await assert.rejects(runScenario(runner, { root, program: "node", args: ["app.js"], timeoutMs: 1000, approve: async () => true }), /requires a Linux-container Docker engine/);
    assert.equal(docker.calls.some(item => item.args[0] === "image"), false);
    assert.equal(docker.calls.some(item => item.args[0] === "run"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("DOCKER_CONTEXT takes precedence over a local-looking DOCKER_HOST and remote context is rejected", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ dockerHost: "ssh://remote-host" });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl, dockerHost: "unix:///var/run/docker.sock", dockerContext: "remote-prod" });
    await assert.rejects(runScenario(runner, { root, program: "node", args: ["app.js"], timeoutMs: 1000, approve: async () => true }), /active Docker endpoint to be local/);
    assert.ok(docker.calls.some(item => item.args[0] === "context" && item.args[2] === "remote-prod"));
    assert.equal(docker.calls.some(item => item.args[0] === "info"), false);
    assert.equal(docker.calls.some(item => item.args[0] === "image"), false);
    assert.equal(docker.calls.some(item => item.args[0] === "run"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("runner refuses an image digest not present locally and never pulls it", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ digests: [] });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    await assert.rejects(runScenario(runner, { root, program: "node", args: ["app.js"], timeoutMs: 1000, approve: async () => true }), /not present locally/);
    assert.equal(docker.calls.some(item => item.args[0] === "run"), false);
    assert.equal(docker.calls.every(item => !item.args.includes("pull")), true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("runner rejects images with declared writable volumes before executing an application", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ volumes: { "/workspace/cache": {}, "/var/lib/example": {} } });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    await assert.rejects(
      runScenario(runner, { root, program: "node", args: ["app.js"], timeoutMs: 1000, approve: async () => true }),
      /declares writable Docker volumes/
    );
    assert.equal(docker.calls.some(call => call.args[0] === "run"), false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("a declared nonzero exit code can be an expected application outcome", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ exitCode: 2 });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    const result = await runScenario(runner, {
      root, program: "node", args: ["src/app.js"], timeoutMs: 1000,
      assertions: [
        { type: "exit_code", value: 2 },
        { type: "stderr_contains", value: "app stderr" }
      ],
      approve: async () => true
    });
    assert.equal(result.exitCode, 2);
    assert.equal(result.processSucceeded, true);
    assert.equal(result.acceptanceVerified, true);
    assert.equal(result.passed, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("matching output before application timeout is not accepted as verified behavior", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ hang: true, outputBeforeHang: "ready\\n" });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl, limits: { maxTimeoutMs: 1000 } });
    const result = await runScenario(runner, {
      root, program: "node", args: ["app.js"], timeoutMs: 1000,
      assertions: [{ type: "exit_code", value: 0 }, { type: "stdout_contains", value: "ready" }],
      approve: async () => true
    });
    assert.equal(result.stdout, "ready\\n");
    assert.equal(result.timedOut, true);
    assert.equal(result.processSucceeded, false);
    assert.equal(result.acceptanceVerified, false);
    assert.equal(result.passed, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("matching output before caller cancellation is not accepted as verified behavior", async () => {
  const root = await makeWorkspace();
  const controller = new AbortController();
  const docker = fakeDocker({
    hang: true,
    outputBeforeHang: "ready\\n",
    onRunStart: () => setTimeout(() => controller.abort(new Error("cancelled during application run")), 40)
  });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl, limits: { maxTimeoutMs: 1000 } });
    const result = await runScenario(runner, {
      root, program: "node", args: ["app.js"], timeoutMs: 1000, signal: controller.signal,
      assertions: [{ type: "exit_code", value: 0 }, { type: "stdout_contains", value: "ready" }],
      approve: async () => true
    });
    assert.equal(result.stdout, "ready\\n");
    assert.equal(result.cancelled, true);
    assert.equal(result.processSucceeded, false);
    assert.equal(result.acceptanceVerified, false);
    assert.equal(result.passed, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("an asynchronous Docker stdin EPIPE fails the scenario and verifies container cleanup", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ stdinError: true });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl });
    await assert.rejects(runScenario(runner, {
      root, program: "node", args: ["src/app.js"], timeoutMs: 1000,
      inputSequence: [{ delayMs: 0, text: "input\\n" }],
      assertions: [{ type: "stdout_contains", value: "app stdout" }],
      approve: async () => true
    }), /Application stdin stream failed: simulated stdin EPIPE/);
    assert.ok(docker.calls.some(item => item.args[0] === "rm" && item.args[2].startsWith("localcoder-")));
    assert.ok(docker.calls.some(item => item.args[0] === "ps"));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("runner timeout stops only its own named container and reports no pass", async () => {
  const root = await makeWorkspace();
  const docker = fakeDocker({ hang: true });
  try {
    const runner = new SandboxRunner({ image: IMAGE, spawnImpl: docker.spawnImpl, limits: { maxTimeoutMs: 1000 } });
    const result = await runScenario(runner, { root, program: "node", args: ["hang.js"], timeoutMs: 1000, approve: async () => true });
    assert.equal(result.sandboxed, true);
    assert.equal(result.timedOut, true);
    assert.equal(result.passed, false);
    assert.ok(docker.calls.some(item => item.args[0] === "rm" && item.args[2].startsWith("localcoder-")));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("run_application is gated by native approval and passes frozen pre-code assertions to the sandbox", async () => {
  const root = await makeWorkspace();
  let approval;
  let invoked = false;
  const oracle = makeTestOracle([{ type: "stdout_contains", value: "ok" }]);
  const state = { testResults: [], acceptanceOracle: oracle, recordAction() {}, recordObservation() {} };
  const sandboxRunner = {
    image: IMAGE,
    async run(options) {
      invoked = true;
      assert.equal(options.root, root);
      assert.equal(options.program, "node");
      assert.deepEqual(options.args, ["src/app.js"]);
      assert.deepEqual(options.proposedFiles, [{ path: "src/new.js", content: "module.exports = 1;" }]);
      assert.deepEqual(options.assertions, [{ type: "stdout_contains", value: "ok" }]);
      assert.equal(options.acceptanceOracle.digest, oracle.digest);
      assert.deepEqual(options.acceptanceOracle.selectedAssertionIds, ["APP-1"]);
      assert.equal(typeof options.approve, "function");
      await options.approve({
        image: IMAGE, program: "node", args: ["src/app.js"], timeoutMs: 5000,
        inputSequence: [{ delayMs: 0, text: "go" }],
        assertions: options.assertions,
        assertionDigest: "e".repeat(64),
        acceptanceOracle: options.acceptanceOracle,
        snapshot: { digest: "f".repeat(64), files: 1, bytes: 10, proposedFiles: ["src/new.js"], manifest: [] }
      });
      return { sandboxed: true, exitCode: 0, passed: true, stdout: "ok" };
    }
  };
  try {
    const executor = new ToolExecutor({
      root, taskState: state,
      commandApproval: async request => { approval = request; return true; },
      sandboxRunner
    });
    executor.proposal = { summary: "Stage application source", changes: [{ path: "src/new.js", content: "module.exports = 1;" }] };
    const result = await executor.execute("run_application", {
      program: "node", args: ["src/app.js"], inputSequence: [{ delayMs: 0, text: "go\\n" }],
      assertionIds: ["APP-1"], timeoutMs: 5000
    });
    assert.equal(invoked, true);
    assert.equal(approval.purpose, "sandbox-execution");
    assert.equal(approval.snapshot.digest, "f".repeat(64));
    assert.equal(approval.assertionDigest, "e".repeat(64));
    assert.deepEqual(approval.assertions, [{ type: "stdout_contains", value: "ok" }]);
    assert.equal(approval.acceptanceOracle.digest, oracle.digest);
    assert.deepEqual(approval.acceptanceOracle.selectedAssertionIds, ["APP-1"]);
    assert.deepEqual(approval.args, ["src/app.js"]);
    assert.equal(result.sandboxed, true);
    assert.equal(state.testResults.length, 1);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("run_application rejects actual NUL bytes in process arguments before invocation", async () => {
  const root = await makeWorkspace();
  let invoked = false;
  try {
    const executor = new ToolExecutor({ root, commandApproval: async () => true,
      sandboxRunner: { image: IMAGE, async run() { invoked = true; return {}; } } });
    await assert.rejects(executor.execute("run_application", { program: "node", args: ["bad\0argument"] }), /Application arguments/);
    assert.equal(invoked, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test("run_application rejects truthy non-function approval values", async () => {
  const root = await makeWorkspace();
  let invoked = false;
  try {
    const executor = new ToolExecutor({
      root, commandApproval: true,
      sandboxRunner: { image: IMAGE, async run() { invoked = true; return {}; } }
    });
    await assert.rejects(executor.execute("run_application", { program: "node", args: ["app.js"] }), /callable native per-scenario approval/);
    assert.equal(invoked, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("run_application cannot start when native command approval is disabled", async () => {
  const root = await makeWorkspace();
  let invoked = false;
  try {
    const executor = new ToolExecutor({
      root, commandApproval: false,
      sandboxRunner: { async run() { invoked = true; return {}; } }
    });
    await assert.rejects(executor.execute("run_application", { program: "node", args: ["app.js"] }), /callable native per-scenario approval/);
    assert.equal(invoked, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
