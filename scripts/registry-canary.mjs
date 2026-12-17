import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

const name = "@vxturestudio/fw-release-control-canary";
const registry = "https://npm.pkg.github.com";
const metadataUrl = "https://api.github.com/orgs/VXTURESTUDIO/packages/npm/fw-release-control-canary";
const mode = process.argv[2];
assert.ok(["pack", "publish", "expect-denial"].includes(mode));
const version = mode === "expect-denial" ? "0.0.1-rc.1" : "0.0.1-rc.0";
const token = process.env.NODE_AUTH_TOKEN;
const directory = await mkdtemp(resolve(tmpdir(), "fw-registry-canary-"));

function npm(args) {
  const windows = process.platform === "win32";
  const executable = windows ? process.execPath : "npm";
  const parameters = windows ? [resolve(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"), ...args] : args;
  return spawnSync(executable, parameters, { cwd: directory,
    encoding: "utf8", timeout: 90000, windowsHide: true, env: {
      ...process.env, npm_config_userconfig: resolve(directory, ".npmrc"),
    } });
}

async function readMetadata(authenticated) {
  return fetch(metadataUrl, { headers: {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(authenticated ? { Authorization: `Bearer ${token}` } : {}),
  }, redirect: "error", signal: AbortSignal.timeout(15000) });
}

try {
  await writeFile(resolve(directory, "package.json"), JSON.stringify({
    name, version, description: "Synthetic package for testing isolated release credentials",
    repository: { type: "git", url: "https://github.com/VXTURESTUDIO/vxture-framework.git" },
    files: ["README.md"], publishConfig: { registry },
  }));
  await writeFile(resolve(directory, "README.md"), "# Release access test\n\nSynthetic package for checking registry access. No runtime code or dependencies.\n");
  const pack = npm(["pack", "--ignore-scripts", "--json"]);
  assert.equal(pack.status, 0, "Canary packing failed");
  const [artifact] = JSON.parse(pack.stdout);
  assert.equal(artifact.name, name);
  assert.equal(artifact.version, version);
  assert.deepEqual(artifact.files.map(file => file.path).sort(), ["README.md", "package.json"]);
  assert.match(artifact.filename, /^vxturestudio-fw-release-control-canary-0\.0\.1-rc\.[01]\.tgz$/);
  if (mode === "pack") {
    console.log("Synthetic package contents verified. Integrity: " + artifact.integrity);
  } else {
    assert.equal(process.env.GITHUB_ACTIONS, "true", "Registry writes require Actions");
    assert.equal(process.env.GITHUB_REPOSITORY, "vxture/framework-release-control");
    assert.equal(process.env.GITHUB_REF, "refs/heads/main");
    assert.ok(token, "Missing registry credential");
    await writeFile(resolve(directory, ".npmrc"), "@vxturestudio:registry=" + registry +
      "\n//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}\n", { mode: 0o600 });
    const publishPackage = () => npm(["publish", "./" + artifact.filename, "--ignore-scripts",
      "--tag", "rc", "--registry", registry, "--json"]);
    if (mode === "expect-denial") {
      const publish = publishPackage();
      assert.equal(publish.status, 1, "Control workflow write was not denied");
      const result = JSON.parse(publish.stdout);
      assert.ok(["E403", "E404", "E401"].includes(result.error?.code), "Unexpected registry failure");
      console.log("GitHub Packages denied the control workflow token.");
    } else {
      let metadata = await readMetadata(true);
      if (metadata.status === 404) {
        assert.equal(publishPackage().status, 0, "Canary publication failed");
        metadata = await readMetadata(true);
      }
      assert.ok(metadata.ok, "Canary metadata could not be read");
      const pkg = await metadata.json();
      assert.equal(pkg.visibility, "private");
      assert.equal(pkg.name, "fw-release-control-canary");
      assert.equal(pkg.repository?.full_name, "VXTURESTUDIO/vxture-framework");
      assert.equal(pkg.version_count, 1, "Unexpected existing canary versions");
      const view = npm(["view", `${name}@${version}`, "dist", "--registry", registry, "--json"]);
      assert.equal(view.status, 0, "Published canary integrity could not be read");
      const published = JSON.parse(view.stdout);
      assert.equal(published.integrity, artifact.integrity, "Published bytes differ");
      const tarballUrl = new URL(published.tarball);
      assert.equal(tarballUrl.origin, registry);
      assert.ok(!tarballUrl.username && !tarballUrl.password);
      const anonymous = await fetch(tarballUrl, { redirect: "manual", signal: AbortSignal.timeout(15000) });
      assert.ok([401, 403, 404].includes(anonymous.status), "Canary archive was not denied to anonymous requests");
      await anonymous.body?.cancel();
      console.log("Approved credential verified the private canary and its published integrity.");
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
