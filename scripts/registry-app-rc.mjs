import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { rcPair, releaseScope } from "./rc-pairs.mjs";

const org = "VXTURESTUDIO";
const registry = "https://npm.pkg.github.com";
const sourceRepo = org + "/vxture-framework";
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const compareInventory = (a, b) => a.localeCompare(b, "en");

function compareStableVersions(a, b) {
  const left = a.split(".").map(BigInt);
  const right = b.split(".").map(BigInt);
  for (const [index, part] of left.entries()) {
    if (part !== right[index]) return part > right[index] ? 1 : -1;
  }
  return 0;
}

export function assertPackageSource(artifacts, selection) {
  const { names, directories } = releaseScope(selection);
  assert.deepEqual(artifacts.map(item => item.name), names);
  for (const [index, { metadata }] of artifacts.entries()) {
    assert.deepEqual(metadata.repository, {
      type: "git", url: "https://github.com/" + sourceRepo + ".git", directory: directories[index],
    }, "Packages must link to the reviewed private FW source");
  }
}

export function assertInitialRcPair(artifacts, selection) {
  rcPair(selection);
  assertPackageSource(artifacts, selection);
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
    const readOptions = args[0] === "view" ? ["--prefer-online"] : [];
    return JSON.parse(run("npm", [...args, ...readOptions, "--json", "--registry=" + registry], {
      cwd: directory, env: {
        PATH: process.env.PATH, HOME: directory, NODE_AUTH_TOKEN: token,
        npm_config_userconfig: join(directory, ".npmrc"), npm_config_globalconfig: join(directory, "global.npmrc"),
        npm_config_cache: join(directory, "npm-cache"), npm_config_fetch_retries: "0",
      },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000,
    }));
  }
  function versionInventory(name) {
    const result = npm(["view", name, "versions"]);
    const versions = Array.isArray(result) ? result : [result];
    assert.ok(versions.every(item => typeof item === "string"), "Invalid registry version inventory");
    return versions.sort(compareInventory);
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
    async assertStableDestination({ name, version }) {
      const slug = name.split("/")[1];
      const response = await metadata(slug);
      assert.ok(response.ok, "Expected existing private RC package");
      const pkg = await response.json();
      assert.equal(pkg.name, slug);
      assert.equal(pkg.visibility, "private");
      assert.equal(pkg.repository?.full_name?.toLowerCase(), sourceRepo.toLowerCase());
      const firstRc = "1.0.0-rc.0";
      const tags = npm(["view", name + "@" + firstRc, "dist-tags"]);
      assert.equal(tags.rc, firstRc);
      const versions = versionInventory(name);
      assert.ok(versions.every(item => item === firstRc || stableVersion.test(item)));
      assert.equal(new Set(versions).size, pkg.version_count, "Registry version inventory is inconsistent");
      assert.equal(versions.length, pkg.version_count, "Registry version inventory contains duplicates");
      assert.ok(versions.includes(firstRc), "The original RC is missing");
      assert.match(version, stableVersion);
      const stable = versions.filter(item => item !== firstRc);
      if (stable.length === 0) {
        assert.equal(tags.latest, undefined, "An RC-only registry must not have a latest stable tag");
      } else {
        assert.ok(stable.includes(tags.latest), "The latest tag must identify an existing stable version");
        assert.ok(stable.every(item => compareStableVersions(item, tags.latest) <= 0), "The latest tag is behind a stable version");
      }
      if (versions.includes(version)) {
        assert.equal(tags.latest, version, "An existing candidate must be the latest stable version");
        const previousVersions = versions.filter(item => item !== version);
        const previousStable = previousVersions.filter(item => item !== firstRc).sort(compareStableVersions);
        return {
          published: true, rc: tags.rc, latest: previousStable.at(-1),
          versionCount: previousVersions.length, versions: previousVersions,
        };
      }
      if (tags.latest) assert.ok(compareStableVersions(version, tags.latest) > 0, "The candidate must advance the stable version");
      assert.throws(() => npm(["view", name + "@" + version, "version"]), error => {
        if (error.status !== 1) return false;
        try { return JSON.parse(error.stdout).error?.code === "E404"; }
        catch { return false; }
      }, "Registry must confirm the stable version is absent");
      return { published: false, rc: tags.rc, latest: tags.latest, versionCount: pkg.version_count, versions };
    },
    async publish({ file, bytes }, tag = "rc") {
      await writeFile(join(directory, file), bytes, { mode: 0o600, flag: "wx" });
      npm(["publish", "./" + file, "--ignore-scripts", "--tag=" + tag, "--access=restricted"]);
    },
    async assertPublished({ name, version, bytes }, previous) {
      const slug = name.split("/")[1];
      const response = await metadata(slug);
      assert.ok(response.ok);
      const pkg = await response.json();
      assert.equal(pkg.name, slug);
      assert.equal(pkg.visibility, "private");
      assert.equal(pkg.repository?.full_name?.toLowerCase(), sourceRepo.toLowerCase());
      assert.equal(pkg.version_count, previous ? previous.versionCount + 1 : 1);
      const dist = npm(["view", name + "@" + version, "dist"]);
      assert.equal(dist.integrity, "sha512-" + createHash("sha512").update(bytes).digest("base64"));
      const tags = npm(["view", name + "@" + version, "dist-tags"]);
      assert.equal(tags.rc, previous ? previous.rc : version);
      if (previous) {
        assert.equal(tags.latest, version);
        assert.deepEqual(versionInventory(name), [...previous.versions, version].sort(compareInventory),
          "Stable publication changed more than one version");
      } else assert.notEqual(tags.latest, version);
      const url = new URL(dist.tarball);
      assert.equal(url.origin, registry);
      assert.ok(!url.username && !url.password);
      const anonymous = await request(url, { redirect: "manual", signal: AbortSignal.timeout(15000) });
      await anonymous.body?.cancel();
      assert.ok([401, 403, 404].includes(anonymous.status), "Package archive must require authentication");
    },
  };
}

export async function publishStableCohort(artifacts, registryApi, recheck, { report = () => {}, wait = pause } = {}) {
  assertPackageSource(artifacts, "all");
  report("Checking the stable registry credential.");
  await registryApi.assertCredential();
  report("Checking the complete stable registry cohort.");
  const targets = await Promise.all(artifacts.map(item => registryApi.assertStableDestination(item)));
  assert.ok(targets.every(target => target.latest === targets[0].latest), "Reconcile the stable cohort before publication");
  const publishedCount = targets.filter(target => target.published).length;
  assert.ok(targets.slice(0, publishedCount).every(target => target.published), "Published candidates must follow cohort order");
  for (const [index, artifact] of artifacts.entries()) {
    const { published, ...before } = targets[index];
    const label = artifact.name + "@" + artifact.version;
    await recheck();
    assert.deepEqual(await registryApi.assertStableDestination(artifact), targets[index]);
    if (published) {
      report("Verifying existing private release " + label + ".");
      await registryApi.assertPublished(artifact, before);
      continue;
    }
    report("Writing " + label + " to the private registry.");
    try {
      await registryApi.publish(artifact, "latest");
    } catch {
      report("The write command did not confirm " + label + ". Checking the registry for a receipt.");
    }
    report("Verifying the registry receipt for " + label + ".");
    for (const delay of [1000, 2000, 4000, 8000, 0]) {
      try {
        await registryApi.assertPublished(artifact, before);
        break;
      } catch (error) {
        if (!delay) throw error;
        await wait(delay);
      }
    }
  }
}

export async function publishToRegistry(artifacts, token, recheck, selection = "app") {
  assert.ok(token, "The approved environment must provide a dedicated package credential");
  const directory = await mkdtemp(join(tmpdir(), "fw-rc-publish-"));
  try {
    await writeFile(join(directory, ".npmrc"),
      "@vxturestudio:registry=https://npm.pkg.github.com\n//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}\n",
      { mode: 0o600, flag: "wx" });
    const registryApi = createRegistryApi(directory, token);
    if (selection === "all") await publishStableCohort(artifacts, registryApi, recheck, { report: message => console.log(message) });
    else await publishInitialRcPair(artifacts, registryApi, recheck, message => console.log(message), selection);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
