import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { verifyAppRcPackages, verifyAppRcSource } from "./app-rc-evidence.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const repo = { full_name: "VXTURESTUDIO/vxture-framework" };
const actor = { type: "User", id: 163819449 };
const bytes = Buffer.from("fictional archive");
const sourceSha = "a".repeat(40);
const request = { sourceSha, prHeadSha: "b".repeat(40), version: "1.0.0-rc.0",
  designSystem: "18.0.0-rc.0", archiveSha256: digest(bytes), artifactId: 4,
  ciRunId: 2, ciRunAttempt: 1, prepareRunId: 3, prepareRunAttempt: 1,
  acceptanceRunId: 5, acceptanceRunAttempt: 1, acceptanceDigest: "c".repeat(64) };
const pull = { number: 1, merged: true, state: "closed", base: { ref: "main", repo },
  user: actor, merged_by: actor, head: { sha: request.prHeadSha }, merge_commit_sha: sourceSha };
const green = { status: "completed", conclusion: "success" };
const run = (id, file, event, name) => ({ ...green, id, repository: repo, head_repository: repo,
  run_attempt: 1, head_sha: sourceSha, head_branch: "main", path: ".github/workflows/" + file,
  event, jobs: [{ ...green, name }] });
const evidence = {
  main: { sha: sourceSha }, pulls: [pull], pull, reviews: [], bytes,
  ci: run(2, "ci.yml", "push", "quality-gate"),
  prepare: run(3, "prepare-app-rc.yml", "workflow_dispatch", "prepare-app-rc"),
  acceptanceRun: run(5, "rc-validation.yml", "workflow_dispatch", "acceptance"),
  artifact: { id: 4, name: "fw-app-rc-" + sourceSha, workflow_run: { id: 3, head_sha: sourceSha },
    expired: false, digest: "sha256:" + request.archiveSha256, size_in_bytes: bytes.length },
};

test("accepts the exact-main release provenance", () => {
  verifyAppRcSource(request, evidence);
});

test("rejects direct push, unresolved review, PR artifacts and replaced bytes", () => {
  for (const change of [
    { main: { sha: request.prHeadSha } },
    { pulls: [] },
    { pull: { ...pull, head: { sha: sourceSha } } },
    { reviews: [{ id: 10, user: actor, state: "CHANGES_REQUESTED" }] },
    { prepare: { ...evidence.prepare, run_attempt: 2 } },
    { acceptanceRun: { ...evidence.acceptanceRun, head_branch: "feature" } },
    { prepare: { ...evidence.prepare, path: ".github/workflows/prepare-app-rc-review.yml", event: "pull_request" } },
    { ci: { ...evidence.ci, jobs: [{ ...green, name: "quality-gate", conclusion: "skipped" }] } },
    { artifact: { ...evidence.artifact, workflow_run: { id: 2, head_sha: sourceSha } } },
    { bytes: Buffer.alloc(bytes.length) },
  ]) {
    assert.throws(() => verifyAppRcSource(request, { ...evidence, ...change }));
  }
});

const core = "@vxturestudio/app-framework";
const server = core + "-server";
const archiveFor = name => ({
  bytes: Buffer.from(name), metadata: { name, private: false, version: request.version,
    publishConfig: { registry: "https://npm.pkg.github.com" },
    ...(name === core ? { peerDependencies: { "@vxture/design-system": request.designSystem } } :
      { dependencies: { [core]: request.version } }) },
});
const manifest = { schemaVersion: 1, sourceSha, channel: "rc", selection: "app",
  acceptanceDigest: request.acceptanceDigest, acceptanceRunId: "5",
  artifacts: [core, server].map(name => ({ name, version: request.version,
    file: name.slice(1).replace("/", "-") + "-" + request.version + ".tgz", sha256: digest(name) })) };
const read = async filename => archiveFor(manifest.artifacts.find(item => item.file === filename).name);

test("accepts the exact App pair with a matching acceptance digest", async () => {
  await verifyAppRcPackages(request, manifest, read);
});

test("rejects review manifests, channel changes, missing peers and changed packages", async () => {
  await assert.rejects(verifyAppRcPackages(request, { schemaVersion: 1, purpose: "private-app-rc-review",
    eligibleForPublication: false, sourceSha, channel: "rc", selection: "app", artifacts: manifest.artifacts }, read));
  await assert.rejects(verifyAppRcPackages(request, { ...manifest, channel: "stable" }, read));
  await assert.rejects(verifyAppRcPackages(request, { ...manifest, artifacts: [manifest.artifacts[0]] }, read));
  await assert.rejects(verifyAppRcPackages(request, manifest, async file => {
    const archive = await read(file);
    return { ...archive, bytes: Buffer.from("changed") };
  }));
  await assert.rejects(verifyAppRcPackages(request, manifest, async file => {
    const archive = await read(file);
    return { ...archive, metadata: { ...archive.metadata, peerDependencies: { "@vxture/design-system": "link:ds" } } };
  }));
  await assert.rejects(verifyAppRcPackages(request, manifest, async file => {
    const archive = await read(file);
    return { ...archive, metadata: { ...archive.metadata,
      publishConfig: { ...archive.metadata.publishConfig, access: "public" } } };
  }));
});
