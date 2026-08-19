import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const entrypoint = path.join(root, "docker", "alh-entrypoint.sh");

test("production image keeps the packaged CLI path and excludes local artifacts", () => {
  const dockerfile = fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
  assert.match(dockerfile, /npm run build -- --rootDir \./);
  assert.match(dockerfile, /USER node/);
  assert.match(dockerfile, /util-linux/);
  assert.match(dockerfile, /^\s*age \\$/m);
  assert.match(dockerfile, /fixture-securities\/fixtures/);
  assert.match(dockerfile, /COPY docker\/alh-entrypoint\.sh \/usr\/local\/bin\/alh-entrypoint/);
  assert.match(dockerfile, /chmod 0555 \/usr\/local\/bin\/alh-entrypoint/);
  assert.doesNotMatch(dockerfile, /COPY --chmod/);
  assert.doesNotMatch(dockerfile, /playwright|chromium/i);

  const dockerignore = fs.readFileSync(path.join(root, ".dockerignore"), "utf8");
  assert.match(dockerignore, /^\*\*$/m);
  assert.doesNotMatch(dockerignore, /^!(?:data|raw|exports|\.env)/m);
});

test("container entrypoint sends every Store, raw, or export writer through one nonblocking advisory lock", () => {
  const syntax = spawnSync("sh", ["-n", entrypoint], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);
  const source = fs.readFileSync(entrypoint, "utf8");
  assert.match(source, /if \[ "\$\{1:-\}" = "sync" \]/);
  assert.match(source, /elif \[ "\$\{1:-\}" = "market" \] && \[ "\$\{2:-\}" = "sync" \]/);
  for (const command of ["market sync", "reconcile capture-mf", "transfers", "report", "export", "import"]) {
    assert.match(source, new RegExp(`writer_command="${command}"`));
  }
  assert.match(source, /if \[ -n "\$writer_command" \]/);
  assert.match(source, /if \[ "\$help_only" = false \]/);
  assert.match(source, /exec 9>"\$lock_file"/);
  assert.match(source, /flock -n 9/);
  assert.equal(source.match(/exec 9>"\$lock_file"/g)?.length, 1);
  assert.match(source, /exec node \/app\/dist\/src\/cli\.js "\$@"/);
  assert.doesNotMatch(source, /rm .*lock|unlink .*lock/);
});

test("SBI entrypoint configuration fails before flock or CLI with fixed secret-free JSON", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-entrypoint-config-"));
  const lockFile = path.join(directory, "sync.lock");
  const failed = spawnSync("sh", [entrypoint, "sync", "sbi-securities", "--json"], {
    env: { ...process.env, ALH_LOCK_FILE: lockFile, SBI_ACCOUNT_ID: "credential=must-not-leak" },
    encoding: "utf8",
  });
  assert.equal(failed.status, 64);
  assert.equal(failed.stderr, "");
  assert.deepEqual(JSON.parse(failed.stdout), {
    command: "sync", status: "failed", results: [], error: "SBI configuration is incomplete",
  });
  assert.doesNotMatch(failed.stdout, /credential=must-not-leak/);
  assert.equal(fs.existsSync(lockFile), false);
  fs.rmSync(directory, { recursive: true, force: true });
});

test("snapshot, query, and help commands do not require or create the writer lock", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-entrypoint-readonly-"));
  const bin = path.join(directory, "bin");
  const lockFile = path.join(directory, "sync.lock");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    for (const args of [
      ["doctor"], ["doctor", "--reconcile"], ["backup"], ["raw", "retention"],
      ["balance"], ["networth"], ["tx"], ["--help"], ["reconcile", "--help"],
      ["export", "--help"], ["sync", "sbi-securities", "--help"], ["mcp"], ["market", "status"],
    ]) {
      const result = spawnSync("/bin/sh", [entrypoint, ...args], {
        env: { PATH: bin, ALH_LOCK_FILE: lockFile },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
      assert.equal(fs.existsSync(lockFile), false, args.join(" "));
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("writer classes share one real container lock, reads bypass it, and process exit releases it", { timeout: 120_000 }, async (context) => {
  if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0) {
    context.skip("Docker daemon is unavailable");
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "alh-entrypoint-docker-"));
  const dockerConfig = path.join(directory, "docker-config");
  const image = `alh-lock-test:${process.pid}-${Date.now()}`;
  const names = ["sbi-holder", "market-holder", "sbi-recovery"].map((name) => `${name}-${process.pid}-${Date.now()}`);
  const [sbiHolder, marketHolder, sbiRecovery] = names;
  const mounts = ["state", "data", "raw", "exports", "imports", "markers"];
  fs.mkdirSync(dockerConfig);
  for (const mount of mounts) fs.mkdirSync(path.join(directory, mount));
  fs.writeFileSync(path.join(directory, "imports", "executions.csv"), "fixture\n");
  fs.writeFileSync(path.join(directory, "imports", "portfolio.csv"), "fixture\n");
  const fakeNode = path.join(directory, "node");
  fs.writeFileSync(fakeNode, `#!/bin/sh
set -eu
trap 'exit 0' TERM INT
case "$RUN_ID" in
  read-*) printf '%s\n' "$*" > "/markers/$RUN_ID.started"; exit 0 ;;
esac
for target in /app/data /app/raw /app/exports; do
  printf '%s\n' "$*" > "$target/$RUN_ID.touched"
done
printf '%s\n' "$*" > "/markers/$RUN_ID.started"
while :; do sleep 1; done
`, { mode: 0o755 });

  const docker = (args: string[], timeout = 30_000) => spawnSync("docker", args, {
    encoding: "utf8", timeout, maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, DOCKER_CONFIG: dockerConfig },
  });
  const commonRun = (name: string, runId: string, detached: boolean) => [
    "run", ...(detached ? ["-d"] : ["--rm"]), "--name", name, "--network", "none",
    "-v", `${path.join(directory, "state")}:/app/state`,
    "-v", `${path.join(directory, "data")}:/app/data`,
    "-v", `${path.join(directory, "raw")}:/app/raw`,
    "-v", `${path.join(directory, "exports")}:/app/exports`,
    "-v", `${path.join(directory, "imports")}:/imports:ro`,
    "-v", `${path.join(directory, "markers")}:/markers`,
    "-v", `${fakeNode}:/usr/local/bin/node:ro`,
    "-e", "ALH_LOCK_FILE=/app/state/sync.lock",
    "-e", `RUN_ID=${runId}`,
    "-e", "SBI_EXECUTIONS_CSV=/imports/executions.csv",
    "-e", "SBI_PORTFOLIO_CSV=/imports/portfolio.csv",
    "-e", "SBI_ACCOUNT_ID=credential=must-not-leak",
    "-e", "SBI_ACCOUNT_CURRENCY=JPY",
    "-e", "SBI_AS_OF_DATE=2026-07-13",
    "-e", "SBI_EXPECTED_SECTIONS=fixture",
    image,
  ];
  const started = (runId: string) => path.join(directory, "markers", `${runId}.started`);
  const touched = (area: string, runId: string) => path.join(directory, area, `${runId}.touched`);
  const waitForStarted = async (runId: string) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      if (fs.existsSync(started(runId))) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`${runId} did not reach the CLI boundary`);
  };
  const stop = (name: string, signal: "SIGTERM" | "SIGKILL") => {
    const killed = docker(["kill", "--signal", signal, name]);
    assert.equal(killed.status, 0, killed.stderr);
    const waited = docker(["wait", name]);
    assert.equal(waited.status, 0, waited.stderr);
    docker(["rm", "-f", name]);
  };
  const assertUntouched = (runId: string) => {
    assert.equal(fs.existsSync(started(runId)), false);
    for (const area of ["data", "raw", "exports"]) assert.equal(fs.existsSync(touched(area, runId)), false, `${area}/${runId}`);
  };

  try {
    const build = docker(["build", "-t", image, "."], 120_000);
    assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
    const runtimeSyntax = docker(["run", "--rm", "--entrypoint", "sh", image, "-n", "/usr/local/bin/alh-entrypoint"]);
    assert.equal(runtimeSyntax.status, 0, runtimeSyntax.stderr);

    const sbi = docker([...commonRun(sbiHolder, "sbi-holder", true), "sync", "sbi-securities", "--json"]);
    assert.equal(sbi.status, 0, sbi.stderr);
    await waitForStarted("sbi-holder");
    const newlyClassified = [
      { command: "reconcile capture-mf", args: ["reconcile", "capture-mf", "--input", "/credential=blocked.db"] },
      { command: "transfers", args: ["transfers", "--json"] },
      { command: "report", args: ["report", "--month", "2026-07"] },
      { command: "export", args: ["export", "--format", "json"] },
      { command: "import", args: ["import", "/credential=blocked.db", "--institution", "mf-legacy"] },
    ];
    for (const [index, blocked] of newlyClassified.entries()) {
      const runId = `new-writer-blocked-${index}`;
      const result = docker([
        ...commonRun(`${runId}-${process.pid}`, runId, false),
        ...blocked.args,
      ]);
      assert.equal(result.status, 75, `${blocked.command}: ${result.stderr}`);
      assert.deepEqual(JSON.parse(result.stdout), {
        command: blocked.command, status: "failed", results: [], error: "sync lock is already held",
      });
      assert.doesNotMatch(result.stdout, /credential=|\/app\/|sync\.lock/);
      assertUntouched(runId);
    }
    const lockFree = [
      ["doctor"], ["doctor", "--reconcile"], ["backup"], ["raw", "retention"],
      ["balance"], ["networth"], ["tx"], ["--help"], ["reconcile", "--help"], ["report", "--help"],
    ];
    for (const [index, args] of lockFree.entries()) {
      const runId = `read-${index}`;
      const result = docker([...commonRun(`${runId}-${process.pid}`, runId, false), ...args]);
      assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
      assert.equal(fs.existsSync(started(runId)), true, args.join(" "));
      for (const area of ["data", "raw", "exports"]) assert.equal(fs.existsSync(touched(area, runId)), false);
    }
    const marketBlocked = docker([
      ...commonRun(`market-blocked-${process.pid}`, "market-blocked", false),
      "market", "sync", "--source", "jquants", "--date", "2026-07-13", "--json",
    ]);
    assert.equal(marketBlocked.status, 75, marketBlocked.stderr);
    assert.deepEqual(JSON.parse(marketBlocked.stdout), {
      command: "market sync", status: "failed", results: [], error: "sync lock is already held",
    });
    assert.doesNotMatch(marketBlocked.stdout, /credential=|\/app\/|sync\.lock/);
    assertUntouched("market-blocked");
    stop(sbiHolder, "SIGTERM");
    assert.equal(fs.existsSync(path.join(directory, "state", "sync.lock")), true);

    const market = docker([
      ...commonRun(marketHolder, "market-holder", true),
      "market", "sync", "--source", "jquants", "--date", "2026-07-13", "--json",
    ]);
    assert.equal(market.status, 0, market.stderr);
    await waitForStarted("market-holder");
    const sbiBlocked = docker([
      ...commonRun(`sbi-blocked-${process.pid}`, "sbi-blocked", false),
      "sync", "sbi-securities", "--json",
    ]);
    assert.equal(sbiBlocked.status, 75, sbiBlocked.stderr);
    assert.deepEqual(JSON.parse(sbiBlocked.stdout), {
      command: "sync", status: "failed", results: [], error: "sync lock is already held",
    });
    assert.doesNotMatch(sbiBlocked.stdout, /credential=|\/app\/|sync\.lock/);
    assertUntouched("sbi-blocked");
    stop(marketHolder, "SIGKILL");
    assert.equal(fs.existsSync(path.join(directory, "state", "sync.lock")), true);

    const recovered = docker([...commonRun(sbiRecovery, "sbi-recovery", true), "sync", "sbi-securities", "--json"]);
    assert.equal(recovered.status, 0, recovered.stderr);
    await waitForStarted("sbi-recovery");
    for (const area of ["data", "raw", "exports"]) assert.equal(fs.existsSync(touched(area, "sbi-recovery")), true);
    stop(sbiRecovery, "SIGTERM");
  } finally {
    for (const name of names) docker(["rm", "-f", name]);
    docker(["image", "rm", "-f", image], 60_000);
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
