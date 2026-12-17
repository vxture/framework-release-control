import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rcPair } from "./rc-pairs.mjs";

const org = "VXTURESTUDIO";
const registry = "https://npm.pkg.github.com";
const sourceRepo = org + "/vxture-framework";

export function assertInitialRcPair(artifacts, selection) {
  const { names, directories } = rcPair(selection);
  assert.deepEqual(artifacts.map(item => item.name), names);
  for (const [index, { metadata }] of artifacts.entries()) {
    assert.deepEqual(metadata.repository, {
      type: "git", url: "https://github.com/" + sourceRepo + ".git", directory: directories[index],
    }, "RC packages must link to the reviewed private FW source");
  }
}

export async function publishInitialRcPair(artifacts, registryApi, recheck, report, selection) {
  assertInitialRcPair(artifacts, selection);
  report("Checking the registry credential.");
  await registryApi.assertCredential();
  report("Checking both registry package names.");
  await Promise.all(artifacts.map(item => registryApi.assertNameAbsent(item.name)));
  for (const [index, artifact] of artifacts.entries()) {
    const label = rcPair(selection).label + (index === 0 ? " core" : " server");
    report("Rechecking approval and source before " + label + ".");
    await recheck();
    report("Writing " + label + " to the private registry.");
    await registryApi.publish(artifact);
    report("Verifying the registry receipt for " + label + ".");
    await registryApi.assertPublished(artifact);
  }
}

export function publishInitialAppPair(artifacts, registryApi, recheck, report = () => {}) {
  return publishInitialRcPair(artifacts, registryApi, recheck, report, "app");
}

export function createRegistryApi(directory, token, { request = fetch, run = execFileSync } = {}) {
  const api = path => request("https://api.github.com" + path, {
    headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28" },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  const metadata = name => api("/orgs/" + org + "/packages/npm/" + encodeURIComponent(name));
  function npm(args) {
    return JSON.parse(run("npm", [...args, "--json", "--registry=" + registry], {
      cwd: directory, env: {
        PATH: process.env.PATH, HOME: directory, NODE_AUTH_TOKEN: token,
        npm_config_userconfig: join(directory, ".npmrc"), npm_config_globalconfig: join(directory, "global.npmrc"),
        npm_config_cache: join(directory, "npm-cache"), npm_config_fetch_retries: "0",
      },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000,
    }));
  }
  return {
    async assertCredential() {
      const identity = await api("/user");
      assert.ok(identity.ok);
      assert.equal((await identity.json()).id, 163819449);
      const scopes = (identity.headers.get("x-oauth-scopes") ?? "").split(",").map(scope => scope.trim());
      assert.ok(scopes.includes("write:packages") && scopes.every(scope => ["read:packages", "write:packages"].includes(scope)));
      const response = await metadata("fw-release-control-canary");
      assert.ok(response.ok, "Registry account access must be established before relying on a 404");
      const canary = await response.json();
      assert.equal(canary.visibility, "private");
      assert.equal(canary.repository?.full_name?.toLowerCase(), sourceRepo.toLowerCase());
      assert.equal(npm(["view", "@vxturestudio/fw-release-control-canary@0.0.1-rc.0", "version"]), "0.0.1-rc.0");
    },
    async assertNameAbsent(name) {
      const response = await metadata(name.split("/")[1]);
      assert.equal(response.status, 404, "Release package name is already occupied or registry access failed");
      await response.body?.cancel();
      assert.throws(() => npm(["view", name, "versions"]), error => {
        if (error.status !== 1) return false;
        try {
          return JSON.parse(error.stdout).error?.code === "E404";
        } catch {
          return false;
        }
      }, "Registry must confirm the package name is absent");
    },
    async publish({ file, bytes }) {
      await writeFile(join(directory, file), bytes, { mode: 0o600, flag: "wx" });
      npm(["publish", "./" + file, "--ignore-scripts", "--tag=rc", "--access=restricted"]);
    },
    async assertPublished({ name, version, bytes }) {
      const slug = name.split("/")[1];
      const response = await metadata(slug);
      assert.ok(response.ok);
      const pkg = await response.json();
      assert.equal(pkg.name, slug);
      assert.equal(pkg.visibility, "private");
      assert.equal(pkg.repository?.full_name?.toLowerCase(), sourceRepo.toLowerCase());
      assert.equal(pkg.version_count, 1);
      const dist = npm(["view", name + "@" + version, "dist"]);
      assert.equal(dist.integrity, "sha512-" + createHash("sha512").update(bytes).digest("base64"));
      const tags = npm(["view", name + "@" + version, "dist-tags"]);
      assert.equal(tags.rc, version);
      assert.notEqual(tags.latest, version);
      const url = new URL(dist.tarball);
      assert.equal(url.origin, registry);
      assert.ok(!url.username && !url.password);
      const anonymous = await request(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
      await anonymous.body?.cancel();
      assert.ok([401, 403, 404].includes(anonymous.status), "Package archive must require authentication");
    },
  };
}

export async function publishToRegistry(artifacts, token, recheck, selection = "app") {
  assert.ok(token, "The approved environment must provide a dedicated package credential");
  const directory = await mkdtemp(join(tmpdir(), "fw-rc-publish-"));
  try {
    await writeFile(join(directory, ".npmrc"),
      "@vxturestudio:registry=https://npm.pkg.github.com\n//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}\n",
      { mode: 0o600, flag: "wx" });
    await publishInitialRcPair(artifacts, createRegistryApi(directory, token), recheck, message => console.log(message), selection);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
