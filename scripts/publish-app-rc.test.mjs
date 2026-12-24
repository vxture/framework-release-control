import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertApprovedPublication } from "./publish-app-rc.mjs";
import { createRegistryApi, publishStableCohort, publishInitialAppPair } from "./registry-app-rc.mjs";
import { releaseScope } from "./rc-pairs.mjs";

const owner = 163819449;
const control = "vxture/framework-release-control";
const source = "VXTURESTUDIO/vxture-framework";
const sha = "a".repeat(40);
const version = "1.0.0-rc.0";
const registry = "https://npm.pkg.github.com";
const controlEnv = {
  GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: control, GITHUB_REF: "refs/heads/main",
  GITHUB_REF_PROTECTED: "true", GITHUB_WORKFLOW_REF: control + "/.github/workflows/publish-app-rc.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_ACTOR_ID: String(owner), GITHUB_RUN_ATTEMPT: "1",
  GITHUB_RUN_ID: "5", GITHUB_SHA: sha, CONTROL_READ_TOKEN: "control-fixture",
};
const environment = {
  name: "package-release", can_admins_bypass: false, deployment_branch_policy: { protected_branches: true },
  protection_rules: [{ type: "required_reviewers", prevent_self_review: false,
    reviewers: [{ type: "User", reviewer: { id: owner } }] }],
};
const approval = { state: "approved", user: { id: owner }, environments: [{ name: "package-release" }] };

test("stable checks every destination and stops if a registry receipt fails", async () => {
  const { names, directories } = releaseScope("all");
  const artifacts = names.map((name, index) => ({ name, version: "1.0.0", metadata: {
    repository: { type: "git", url: "https://github.com/" + source + ".git", directory: directories[index] },
  } }));
  const writes = [];
  const prior = { rc: version, versionCount: 1 };
  let occupied = names[3], splitCohort = false, failReceipt = false, rechecks = 0;
  const options = { wait: async () => {} };
  const api = {
    assertCredential: async () => {},
    async assertStableDestination({ name }) {
      if (name === occupied) throw Error("occupied");
      return { ...prior, published: false, ...(splitCohort && name === names[3] ? { latest: "1.0.0" } : {}) };
    },
    async publish(item, tag) { assert.equal(tag, "latest"); writes.push(item.name); },
    async assertPublished(_item, before) {
      assert.deepEqual(before, prior);
      if (failReceipt) throw Error("unknown receipt");
    },
  };
  const recheck = async () => { rechecks++; };
  await assert.rejects(publishStableCohort(artifacts, api, recheck), /occupied/);
  assert.deepEqual(writes, []);
  occupied = undefined;
  splitCohort = true;
  await assert.rejects(publishStableCohort(artifacts, api, recheck), /Reconcile the stable cohort/);
  assert.deepEqual(writes, []);
  splitCohort = false;
  failReceipt = true;
  await assert.rejects(publishStableCohort(artifacts, api, recheck, options), /unknown receipt/);
  assert.deepEqual(writes, names.slice(0, 1));
  writes.length = rechecks = 0;
  failReceipt = false;
  await publishStableCohort(artifacts, api, recheck);
  assert.deepEqual(writes, names);
  assert.equal(rechecks, 4);
});

test("stable recovery verifies the first package before writing the remaining three once", async () => {
  const { names, directories } = releaseScope("all");
  const artifacts = names.map((name, index) => ({ name, version: "2.0.3", metadata: {
    repository: { type: "git", url: "https://github.com/" + source + ".git", directory: directories[index] },
  } }));
  const prior = { rc: version, latest: "2.0.2", versionCount: 2, versions: [version, "2.0.2"] };
  const published = new Set([names[0]]);
  const events = [];
  let wrongBytes = true;
  let receiptPending = true;
  const api = {
    assertCredential: async () => {},
    assertStableDestination: async ({ name }) => ({ ...prior, published: published.has(name) }),
    async publish({ name }) {
      events.push("write " + name);
      published.add(name);
      if (name === names[1]) throw Error("The write completed but the client lost its response");
    },
    async assertPublished({ name }, before) {
      assert.deepEqual(before, prior);
      events.push("receipt " + name);
      if (name === names[0] && wrongBytes) throw Error("Wrong tarball");
      if (name === names[1] && receiptPending) {
        receiptPending = false;
        throw Error("Receipt not visible yet");
      }
    },
  };
  const recheck = async () => events.push("recheck");
  const options = { wait: async delay => events.push("wait " + delay) };
  await assert.rejects(publishStableCohort(artifacts, api, recheck, options), /Wrong tarball/);
  assert.deepEqual(events, ["recheck", "receipt " + names[0]]);
  wrongBytes = false;
  published.add(names[2]);
  await assert.rejects(publishStableCohort(artifacts, api, recheck, options), /cohort order/);
  assert.deepEqual(events, ["recheck", "receipt " + names[0]]);
  published.delete(names[2]);
  events.length = 0;
  await publishStableCohort(artifacts, api, recheck, options);
  assert.deepEqual(events, [
    "recheck", "receipt " + names[0],
    "recheck", "write " + names[1], "receipt " + names[1], "wait 1000", "receipt " + names[1],
    "recheck", "write " + names[2], "receipt " + names[2],
    "recheck", "write " + names[3], "receipt " + names[3],
  ]);
  events.length = 0;
  await publishStableCohort(artifacts, api, recheck, options);
  assert.deepEqual(events.filter(event => event.startsWith("write")), []);
});

test("stable upgrade preserves the RC and recognizes only the latest candidate as recoverable", async () => {
  const name = "@vxturestudio/app-framework";
  const artifact = { name, version: "2.0.0", bytes: Buffer.from("reviewed stable bytes") };
  const integrity = "sha512-" + createHash("sha512").update(artifact.bytes).digest("base64");
  let latest = "1.0.0";
  let versions = [version, latest];
  let isPrivate = true;
  let versionCount = versions.length;
  const api = createRegistryApi("fixture", "package-fixture", {
    async request(url) {
      if (url instanceof URL) return new Response(null, { status: 404 });
      return Response.json({ name: "app-framework", visibility: isPrivate ? "private" : "public",
        repository: { full_name: source }, version_count: versionCount });
    },
    run(_executable, args) {
      if (args[2] === "dist-tags") return JSON.stringify({ rc: version, latest });
      if (args[2] === "dist") return JSON.stringify({ integrity, tarball: registry + "/download/fixture" });
      if (args[2] === "versions") return JSON.stringify(versions);
      assert.equal(args[2], "version");
      throw Object.assign(Error("missing"), { status: 1, stdout: JSON.stringify({ error: { code: "E404" } }) });
    },
  });
  const before = await api.assertStableDestination(artifact);
  assert.equal(before.latest, "1.0.0");
  for (const badVersion of ["0.9.0", "2.0.0-rc.0"]) {
    await assert.rejects(api.assertStableDestination({ ...artifact, version: badVersion }));
  }
  versionCount++;
  await assert.rejects(api.assertStableDestination(artifact), /inventory/);
  versions.push("1.5.0");
  await assert.rejects(api.assertStableDestination(artifact), /behind/);
  versions = [version, "1.0.0", "2.0.0"];
  await assert.rejects(api.assertStableDestination(artifact), /behind/);
  latest = "2.0.0";
  assert.deepEqual(await api.assertStableDestination(artifact), { ...before, published: true });
  await api.assertPublished(artifact, before);
  versions[1] = "1.1.0";
  await assert.rejects(api.assertPublished(artifact, before), /more than one version/);
  isPrivate = false;
  await assert.rejects(api.assertStableDestination({ ...artifact, version: "3.0.0" }));
});

function controlApi({ main = sha, reviews = [approval], protection = environment } = {}) {
  const routes = { "/commits/main": { sha: main }, "/actions/runs/5/approvals": reviews,
    "/environments/package-release": protection };
  return async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer control-fixture");
    const path = url.replace("https://api.github.com/repos/" + control, "");
    assert.ok(Object.hasOwn(routes, path));
    return Response.json(routes[path]);
  };
}

function pair() {
  return ["", "-server"].map(suffix => ({
    name: "@vxturestudio/app-framework" + suffix, version,
    file: "vxturestudio-app-framework" + suffix + "-" + version + ".tgz",
    bytes: Buffer.from("fixture " + suffix),
    metadata: { repository: { type: "git", url: "https://github.com/" + source + ".git",
      directory: "packages/framework" + suffix } },
  }));
}

test("the published workflow resolves approval on its current protected main", async () => {
  await assertApprovedPublication(controlEnv, controlApi());
  for (const overrides of [
    { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_ACTOR_ID: "9" }, { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_ACTIONS: "false" }, { GITHUB_EVENT_NAME: "push" }, { GITHUB_WORKFLOW_REF: "another/workflow" },
  ]) {
    await assert.rejects(assertApprovedPublication({ ...controlEnv, ...overrides }, controlApi()));
  }
  for (const options of [
    { reviews: [] }, { reviews: [{ ...approval, state: "rejected" }] },
    { reviews: [{ ...approval, user: { id: 9 } }] },
    { protection: { ...environment, can_admins_bypass: true } }, { main: "b".repeat(40) },
  ]) {
    await assert.rejects(assertApprovedPublication(controlEnv, controlApi(options)));
  }
});

function callsForRelease({ occupied, writeError, receiptError } = {}) {
  const events = [];
  const registryApi = {
    assertCredential: async () => events.push("credential"),
    assertNameAbsent: async name => {
      events.push("absent " + name);
      if (name === occupied) throw Error("occupied");
    },
    publish: async item => {
      events.push("publish " + item.name);
      if (item.name === writeError) throw Error("uncertain write");
    },
    assertPublished: async item => {
      events.push("receipt " + item.name);
      if (item.name === receiptError) throw Error("unverified receipt");
    },
  };
  const recheck = async () => events.push("recheck");
  return { events, registryApi, recheck };
}

test("the complete inventory is checked before core and then server publication", async () => {
  const [core, server] = pair();
  const { events, registryApi, recheck } = callsForRelease();
  await publishInitialAppPair([core, server], registryApi, recheck);
  assert.deepEqual(events, [
    "credential", "absent " + core.name, "absent " + server.name,
    "recheck", "publish " + core.name, "receipt " + core.name,
    "recheck", "publish " + server.name, "receipt " + server.name,
  ]);
});

test("an occupied or mislinked package stops all writes", async () => {
  const artifacts = pair();
  const { events, registryApi, recheck } = callsForRelease({ occupied: artifacts[1].name });
  await assert.rejects(publishInitialAppPair(artifacts, registryApi, recheck), /occupied/);
  assert.equal(events.length, 3);
  artifacts[1].metadata.repository.url = "https://github.com/vxture/another-repository";
  await assert.rejects(publishInitialAppPair(artifacts, registryApi, recheck), /reviewed private FW source/);
  assert.equal(events.length, 3);
});

test("an uncertain core write, failed core receipt or source drift stops server publication", async () => {
  const artifacts = pair();
  const [core] = artifacts;
  for (const option of [{ writeError: core.name }, { receiptError: core.name }, {}]) {
    const { events, registryApi, recheck } = callsForRelease(option);
    const checkForDrift = async () => {
      await recheck();
      if (events.includes("receipt " + core.name)) throw Error("source drift");
    };
    await assert.rejects(publishInitialAppPair(artifacts, registryApi, checkForDrift));
    assert.deepEqual(events.filter(event => event.startsWith("publish ")), ["publish " + core.name]);
  }
});

test("registry commands are restricted and post-write receipts must prove private immutable bytes", async () => {
  const [artifact] = pair();
  const { file, bytes, name } = artifact;
  const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
  const directory = await mkdtemp(join(tmpdir(), "fw-app-rc-registry-test-"));
  let metadataStatus = 404;
  let privacyStatus = 401;
  let visibility = "private";
  let registryIntegrity = integrity;
  let scopes = "read:packages, write:packages";
  let npmError = "E404";
  let latest;
  let wrote = false;
  const request = async (url, options) => {
    if (url instanceof URL) {
      assert.equal(options.headers, undefined);
      assert.equal(options.redirect, "manual");
      return new Response(null, { status: privacyStatus });
    }
    assert.equal(options.headers.Authorization, "Bearer package-fixture");
    if (url.endsWith("/user")) return Response.json({ id: owner }, { headers: { "x-oauth-scopes": scopes } });
    if (url.endsWith("/fw-release-control-canary")) {
      return Response.json({ visibility: "private", repository: { full_name: source } });
    }
    assert.ok(url.endsWith("/app-framework"));
    return metadataStatus === 200
      ? Response.json({ name: "app-framework", visibility, repository: { full_name: source }, version_count: 1 })
      : Response.json({ message: "Package not found.", status: String(metadataStatus) }, { status: metadataStatus });
  };
  function run(executable, args, options) {
    assert.equal(executable, "npm");
    assert.equal(args.at(-1), "--registry=" + registry);
    assert.deepEqual(Object.keys(options.env).sort(), [
      "HOME", "NODE_AUTH_TOKEN", "PATH", "npm_config_cache", "npm_config_fetch_retries",
      "npm_config_globalconfig", "npm_config_userconfig",
    ]);
    if (args[0] === "publish") {
      assert.deepEqual(args.slice(1, -2), ["./" + file, "--ignore-scripts", "--tag=rc", "--access=restricted"]);
      wrote = true;
      return "{}";
    }
    if (args[1] === "@vxturestudio/fw-release-control-canary@0.0.1-rc.0" && args[2] === "version") {
      return JSON.stringify("0.0.1-rc.0");
    }
    if (args[2] === "versions") {
      throw Object.assign(Error("fixture"), { status: 1, stdout: JSON.stringify({ error: { code: npmError } }) });
    }
    assert.equal(args[1], name + "@" + version);
    const info = {
      dist: { integrity: registryIntegrity, tarball: registry + "/download/fixture" },
      "dist-tags": { rc: version, latest },
    };
    return JSON.stringify(info[args[2]]);
  }
  try {
    const api = createRegistryApi(directory, "package-fixture", { request, run });
    await api.assertCredential();
    scopes = "repo, write:packages";
    await assert.rejects(api.assertCredential());
    await api.assertNameAbsent(name);
    for (const code of ["E401", "E403", "ENOTFOUND"]) {
      npmError = code;
      await assert.rejects(api.assertNameAbsent(name));
    }
    npmError = "E404";
    for (const status of [200, 401, 403, 503]) {
      metadataStatus = status;
      await assert.rejects(api.assertNameAbsent(name));
    }
    await api.publish(artifact);
    assert.equal(wrote, true);
    assert.deepEqual(await readFile(join(directory, file)), bytes);
    metadataStatus = 200;
    await api.assertPublished(artifact);
    visibility = "public";
    await assert.rejects(api.assertPublished(artifact));
    visibility = "private";
    registryIntegrity = "wrong";
    await assert.rejects(api.assertPublished(artifact));
    registryIntegrity = integrity;
    latest = version;
    await assert.rejects(api.assertPublished(artifact));
    latest = undefined;
    privacyStatus = 200;
    await assert.rejects(api.assertPublished(artifact));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("only the manual write step receives the package token", async () => {
  const workflow = await readFile(new URL("../.github/workflows/publish-app-rc.yml", import.meta.url), "utf8");
  const [dryRun, publish] = workflow.split("      - name: Publish and verify");
  assert.match(dryRun, /default: false/);
  assert.match(dryRun, /environment: package-release/);
  assert.match(dryRun, /--verify-only/);
  assert.doesNotMatch(dryRun, /FW_APP_RC_PACKAGES_TOKEN/);
  assert.match(publish, /if: inputs.publish/);
  assert.match(publish, /secrets\.FW_APP_RC_PACKAGES_TOKEN/);
  assert.match(publish, /--publish/);
  assert.doesNotMatch(workflow, /packages: write|upload-artifact|pull_request/);
});

test("AI requires its native workflow approval and references a separate write secret", async () => {
  const aiEnv = { ...controlEnv, GITHUB_WORKFLOW_REF: controlEnv.GITHUB_WORKFLOW_REF.replace("publish-app-rc", "publish-ai-rc") };
  await assertApprovedPublication(aiEnv, controlApi(), "ai");
  await assert.rejects(assertApprovedPublication(controlEnv, controlApi(), "ai"));
  await assert.rejects(assertApprovedPublication(aiEnv, controlApi({ reviews: [] }), "ai"));
  const workflow = await readFile(new URL("../.github/workflows/publish-ai-rc.yml", import.meta.url), "utf8");
  const [verifyOnly, publish] = workflow.split("      - name: Publish and verify");
  assert.match(verifyOnly, /default: false/);
  assert.match(verifyOnly, /environment: package-release/);
  assert.match(verifyOnly, /FW_AI_RC_REQUEST/);
  assert.doesNotMatch(verifyOnly, /PACKAGES_TOKEN/);
  assert.match(publish, /FW_AI_RC_PACKAGES_TOKEN/);
  assert.doesNotMatch(workflow, /FW_APP_RC|packages: write/);
});
