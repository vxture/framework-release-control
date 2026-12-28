import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { releaseScope } from "./rc-pairs.mjs";

const ownerId = 163819449;
const sourceRepo = "vxturestudio/vxture-framework";
const sha = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const rc = /^(?!0\.0\.0-)(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-rc\.(0|[1-9][0-9]*)$/;
const stable = /^(?!0\.0\.0$)(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const id = value => Number.isSafeInteger(value) && value > 0;
const exactRepo = repo => repo?.full_name?.toLowerCase() === sourceRepo;
const sha256 = value => createHash("sha256").update(value).digest("hex");
const successful = value => value?.status === "completed" && value.conclusion === "success";

function exactRun(run, expected, sourceSha) {
  assert.ok(id(expected.id) && id(expected.attempt));
  assert.ok(exactRepo(run.repository) && exactRepo(run.head_repository), "Unexpected run repository");
  assert.equal(run.id, expected.id);
  assert.equal(run.run_attempt, expected.attempt);
  assert.equal(run.head_sha, sourceSha);
  assert.equal(run.head_branch, "main");
  assert.equal(run.path, expected.path);
  assert.equal(run.event, expected.event);
  assert.ok(successful(run), "Run did not succeed");
  const job = run.jobs.filter(item => item.name === expected.job);
  assert.equal(job.length, 1, "Missing or ambiguous required job");
  assert.ok(successful(job[0]), "Required job did not succeed");
}

/** Validate trusted API responses and the approved archive bytes before unpacking. */
export function verifyAppRcSource(request, { main, pulls, pull, reviews, ci, prepare, acceptanceRun, artifact, bytes }, selection = "app") {
  const { prepareJob } = releaseScope(selection);
  const stableRelease = selection === "all";
  const publicStable = stableRelease && request.sourceVisibility === "public";
  assert.match(request.sourceSha, sha);
  assert.match(request.prHeadSha, sha);
  assert.match(request.version, stableRelease ? stable : rc);
  assert.match(request.archiveSha256, hash);
  assert.ok(id(request.artifactId));
  assert.equal(main.sha, request.sourceSha, "FW main changed");
  assert.ok(Array.isArray(pulls) && pulls.length < 100, "Incomplete PR association");
  const associated = pulls.filter(item => item.merge_commit_sha === request.sourceSha && item.base?.ref === "main");
  assert.equal(associated.length, 1, "Exact main commit requires one merged PR");
  assert.equal(pull.number, associated[0].number);
  assert.equal(pull.merged, true);
  assert.equal(pull.state, "closed");
  assert.equal(pull.merge_commit_sha, request.sourceSha);
  assert.equal(pull.head?.sha, request.prHeadSha);
  assert.equal(pull.base?.ref, "main");
  assert.ok(exactRepo(pull.base?.repo));
  for (const user of [pull.user, pull.merged_by]) {
    assert.equal(user?.type, "User");
    assert.equal(user.id, ownerId);
  }
  assert.ok(Array.isArray(reviews) && reviews.length < 100, "Incomplete PR reviews");
  const decisions = new Map();
  for (const review of [...reviews].sort((left, right) => left.id - right.id)) {
    assert.ok(id(review.id) && id(review.user?.id));
    if (["CHANGES_REQUESTED", "APPROVED", "DISMISSED"].includes(review.state)) {
      decisions.set(review.user.id, review.state);
    }
  }
  assert.ok(![...decisions.values()].includes("CHANGES_REQUESTED"), "Unresolved requested changes");
  exactRun(ci, { id: request.ciRunId, attempt: request.ciRunAttempt,
    path: ".github/workflows/ci.yml", event: "push", job: "quality-gate" }, request.sourceSha);
  exactRun(prepare, { id: request.prepareRunId, attempt: request.prepareRunAttempt,
    path: `.github/workflows/${prepareJob}.yml`, event: "workflow_dispatch", job: prepareJob }, request.sourceSha);
  exactRun(acceptanceRun, { id: request.acceptanceRunId, attempt: request.acceptanceRunAttempt,
    path: stableRelease ? ".github/workflows/pl-final-validation.yml" : ".github/workflows/rc-validation.yml",
    event: "workflow_dispatch", job: publicStable ? "isolated-acceptance" : stableRelease ? "stable-acceptance" : "acceptance" }, request.sourceSha);
  assert.equal(artifact.id, request.artifactId);
  assert.equal(artifact.name, publicStable ? `fw-stable-source-${request.sourceSha}`
    : stableRelease ? `fw-stable-${request.sourceSha}` : `fw-${selection}-rc-${request.sourceSha}`);
  assert.equal(artifact.workflow_run?.id, prepare.id);
  assert.equal(artifact.workflow_run.head_sha, request.sourceSha);
  assert.equal(artifact.expired, false);
  const approvedArtifactHash = publicStable ? request.sourceProofSha256 : request.archiveSha256;
  assert.match(approvedArtifactHash, hash);
  assert.equal(artifact.digest, `sha256:${approvedArtifactHash}`);
  assert.equal(bytes.byteLength, artifact.size_in_bytes);
  assert.equal(sha256(bytes), approvedArtifactHash, "Artifact digest differs");
}

/** Verify a release-format manifest and both archive inventories before any write. */
export async function verifyAppRcPackages(request, manifest, readPackage, selection = "app") {
  const { names } = releaseScope(selection);
  const channel = selection === "all" ? "stable" : "rc";
  const versionPattern = channel === "stable" ? stable : rc;
  assert.match(request.sourceSha, sha);
  assert.match(request.version, versionPattern);
  assert.match(request.acceptanceDigest, hash);
  assert.equal(manifest.schemaVersion, 1);
  assert.notEqual(manifest.eligibleForPublication, false, "Review bundles cannot publish");
  assert.equal(manifest.sourceSha, request.sourceSha);
  assert.equal(manifest.channel, channel);
  assert.equal(manifest.selection, selection);
  assert.equal(manifest.acceptanceDigest, request.acceptanceDigest);
  assert.ok(id(request.acceptanceRunId));
  assert.equal(manifest.acceptanceRunId, String(request.acceptanceRunId));
  assert.deepEqual(manifest.artifacts.map(item => item.name), names, "Release pair is incomplete or out of order");
  for (const release of manifest.artifacts) {
    assert.equal(release.version, request.version);
    assert.equal(release.file, `${release.name.slice(1).replace("/", "-")}-${release.version}.tgz`);
    assert.match(release.sha256, hash);
    const { bytes, metadata } = await readPackage(release.file);
    assert.equal(sha256(bytes), release.sha256, "Package digest differs");
    assert.equal(metadata.name, release.name);
    assert.equal(metadata.version, release.version);
    assert.equal(metadata.private, false);
    assert.deepEqual(metadata.publishConfig, { registry: "https://npm.pkg.github.com" });
    const internal = Object.entries(metadata.dependencies ?? {}).filter(([name]) => name.startsWith("@vxturestudio/"));
    const isServer = release.name.endsWith("-server");
    assert.deepEqual(internal, isServer ? [[release.name.slice(0, -7), request.version]] : []);
    assert.ok(!Object.values({ ...metadata.dependencies, ...metadata.peerDependencies }).some(
      version => typeof version !== "string" || /^(workspace|file|link):/.test(version)), "Unresolved local dependency");
    if (!isServer) {
      assert.match(request.designSystem, versionPattern);
      assert.equal(metadata.peerDependencies?.["@vxture/design-system"], request.designSystem);
    }
  }
}
