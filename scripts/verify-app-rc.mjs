import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { releaseScope, stableCategories, stableDeferredAcceptance } from "./rc-pairs.mjs";
import { verifyAppRcPackages, verifyAppRcSource } from "./app-rc-evidence.mjs";

const source = "VXTURESTUDIO/vxture-framework";
const endpoint = `https://api.github.com/repos/${source}`;
const maxArchive = 32 * 1024 * 1024;
const maxProof = 16 * 1024;
const ownerId = 163819449;
const integer = value => Number.isSafeInteger(value) && value > 0;
const sha = /^[0-9a-f]{40}$/;
const hash = /^[0-9a-f]{64}$/;
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const categories = ["frameworkImplementation", "packedConsumers", "productIsolation",
  "browserServerBoundary", "candidateHostAcceptance"];
const deferred = ["figmaParity", "vxtplAcceptance", "realPlatformAcceptance", "userVisualAcceptance"];

function approvedRequest(text, approvalDigest, selection) {
  assert.match(approvalDigest, hash);
  assert.equal(digest(text), approvalDigest, "The approval does not match the private request");
  const request = JSON.parse(text);
  if (selection === "ai") {
    assert.equal(request.selection, "ai");
    assert.match(request.productSha, sha);
  } else if (selection === "all") {
    assert.equal(request.selection, "all");
    assert.equal(request.channel, "stable");
    assert.match(request.productSha, sha);
  } else {
    assert.equal(request.selection ?? "app", "app");
  }
  if (request.sourceVisibility === "public") {
    assert.equal(selection, "all");
    if (request.evidenceTransport === "environment") {
      assert.equal(request.draftReleaseId, undefined);
      assert.equal(request.draftAssetId, undefined);
    } else {
      assert.equal(request.evidenceTransport, undefined);
      assert.ok(integer(request.draftReleaseId) && integer(request.draftAssetId));
    }
    assert.match(request.sourceProofSha256, hash);
  } else {
    assert.ok(request.sourceVisibility === undefined || request.sourceVisibility === "private");
    assert.equal(request.evidenceTransport, undefined);
  }
  for (const key of ["sourceSha", "prHeadSha"]) assert.match(request[key], sha);
  for (const key of ["archiveSha256", "acceptanceDigest"]) assert.match(request[key], hash);
  for (const key of ["ciRunId", "ciRunAttempt", "prepareRunId", "prepareRunAttempt",
    "acceptanceRunId", "acceptanceRunAttempt", "artifactId"]) assert.ok(integer(request[key]));
  return request;
}

export function verifyAcceptance(request, acceptance, evidence, selection = "app") {
  const stable = selection === "all";
  const required = stable ? stableCategories : categories;
  assert.equal(acceptance.schemaVersion, 1);
  assert.equal(acceptance.sourceSha, request.sourceSha);
  assert.match(acceptance.sourceDigest, hash);
  assert.equal(acceptance.channel, stable ? "stable" : "rc");
  assert.equal(acceptance.selection, selection);
  assert.deepEqual(acceptance.deferredAcceptance, stable ? stableDeferredAcceptance : deferred);
  assert.equal(digest(JSON.stringify(acceptance)), request.acceptanceDigest);
  assert.equal(Object.keys(acceptance.acceptance).length, required.length);
  assert.ok(required.every(group => Object.hasOwn(acceptance.acceptance, group)));
  const files = new Set();
  for (const group of required) {
    const entry = acceptance.acceptance[group];
    assert.equal(entry.status, "passed");
    assert.ok(Array.isArray(entry.artifacts) && entry.artifacts.length > 0);
    for (const file of entry.artifacts) {
      assert.match(file.path, /^output\/release\/acceptance\/[A-Za-z0-9][A-Za-z0-9_.-]*$/);
      assert.match(file.sha256, hash);
      assert.ok(!files.has(file.path));
      files.add(file.path);
      assert.equal(evidence[file.path], file.sha256);
    }
  }
  assert.equal(Object.keys(evidence).length, files.size);
}

export function verifyStableConsumer(input, acceptance, manifest, candidate) {
  assert.ok(acceptance.acceptance.packedConsumers.artifacts.some(
    item => item.path === "output/release/acceptance/stable-consumer.json"));
  assert.equal(candidate.frameworkSha, input.sourceSha);
  assert.equal(candidate.productSha, input.productSha);
  assert.equal(candidate.designSystem, input.designSystem);
  assert.equal(candidate.passed, true);
  assert.deepEqual(candidate.packages, manifest.artifacts.map(({ name, file, version, sha256 }) => ({ name, file, version, sha256 })));
}

export function verifyAiProductAcceptance(input, acceptance, manifest, candidate) {
  assert.ok(acceptance.acceptance.candidateHostAcceptance.artifacts.some(
    item => item.path === "output/release/acceptance/candidate-host-ai.json"));
  assert.equal(candidate.frameworkSha, input.sourceSha);
  assert.equal(candidate.productSha, input.productSha);
  assert.equal(candidate.scope, "synthetic-host-not-production");
  assert.equal(candidate.result.scope, "synthetic-postgres-not-production");
  assert.equal(candidate.result.passed, true);
  assert.deepEqual(candidate.result.typecheck, { strict: true, skipLibCheck: false, sourceAliases: false });
  assert.ok(candidate.result.checks.length >= 5 && candidate.result.checks.every(check => check.passed === true));
  assert.deepEqual(candidate.result.packages, manifest.artifacts.map(({ name, file, version, sha256 }) => ({ name, file, version, sha256 })));
}

function inspect(bytes, selection) {
  const python = process.platform === "win32" ? "python" : "python3";
  const result = spawnSync(python, [fileURLToPath(new URL("inspect-app-rc-archive.py", import.meta.url)), selection],
    { input: bytes, encoding: "utf8", maxBuffer: 48 * 1024 * 1024, timeout: 30000, windowsHide: true,
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("FW_"))) });
  assert.equal(result.status, 0, "Archive inspection failed");
  return JSON.parse(result.stdout);
}

function checkHttp(response, message) {
  if (!response.ok) throw new Error(message, { cause: { httpStatus: response.status } });
}

export async function verifyFrameworkArchive(selection, text, requestDigest, token, request = fetch, stage = () => {}, loadEnvironmentArchive) {
  releaseScope(selection);
  stage("sealed request and provenance credential");
  const input = approvedRequest(text, requestDigest, selection);
  const publicStable = input.sourceVisibility === "public";
  const environmentEvidence = input.evidenceTransport === "environment";
  assert.ok(token);
  const api = (path, redirect = "error", accept = "application/vnd.github+json") => request(endpoint + path, {
    headers: { Authorization: `Bearer ${token}`, Accept: accept,
      "X-GitHub-Api-Version": "2022-11-28" },
    redirect, signal: AbortSignal.timeout(15000),
  });
  const get = async path => {
    const result = await api(path);
    checkHttp(result, "Release evidence API request failed");
    assert.ok(!result.headers.get("link")?.includes('rel="next"'), "Incomplete private evidence response");
    return result.json();
  };
  const run = async (id, attempt) => {
    const [latest, response] = await Promise.all([get(`/actions/runs/${id}`),
      get(`/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`)]);
    assert.equal(response.total_count, response.jobs.length, "Incomplete workflow jobs");
    return { ...latest, jobs: response.jobs };
  };
  stage("source repository, CI and preparation metadata");
  const path = `/actions/artifacts/${input.artifactId}`;
  const [repository, main, pulls, ci, prepare, acceptanceRun, artifact] = await Promise.all([
    get(""), get("/commits/main"), get(`/commits/${input.sourceSha}/pulls?per_page=100`),
    run(input.ciRunId, input.ciRunAttempt), run(input.prepareRunId, input.prepareRunAttempt),
    run(input.acceptanceRunId, input.acceptanceRunAttempt), get(path),
  ]);
  assert.equal(repository.private, !publicStable);
  if (publicStable) {
    assert.equal(repository.visibility, "public");
    assert.equal((await get("/branches/main")).protected, true);
  }
  assert.equal(repository.full_name?.toLowerCase(), source.toLowerCase());
  assert.equal(repository.default_branch, "main");
  assert.equal(main.sha, input.sourceSha, "FW main changed");
  const associated = pulls.filter(item => item.merge_commit_sha === input.sourceSha && item.base?.ref === "main");
  assert.equal(associated.length, 1, "Exact main requires one merged PR");
  const pr = associated[0].number;
  assert.ok(integer(pr));
  const [pull, reviews] = await Promise.all([get(`/pulls/${pr}`), get(`/pulls/${pr}/reviews?per_page=100`)]);
  async function readArchive(path, size, max, accept) {
    assert.ok(integer(size) && size <= max, "Invalid archive size");
    let file = await api(path, "manual", accept);
    if (file.status === 302) {
      const download = new URL(file.headers.get("location") ?? "");
      assert.ok(download.protocol === "https:" && !download.username && !download.password);
      file = await request(download, { redirect: "error", signal: AbortSignal.timeout(30000) });
    }
    checkHttp(file, "Release archive download failed");
    assert.ok(file.body);
    const chunks = [];
    let count = 0;
    for await (const chunk of file.body) {
      count += chunk.byteLength;
      assert.ok(count <= size, "Archive exceeds the declared size");
      chunks.push(chunk);
    }
    assert.equal(count, size, "Archive size differs");
    return Buffer.concat(chunks, count);
  }
  async function draftAsset() {
    const releasePath = "/releases/" + input.draftReleaseId;
    const [release, anonymous] = await Promise.all([
      get(releasePath),
      request(endpoint + releasePath, { redirect: "error", signal: AbortSignal.timeout(15000) }),
    ]);
    assert.equal(anonymous.status, 404, "Release is accessible anonymously");
    assert.equal(release.id, input.draftReleaseId);
    assert.equal(release.draft, true, "Stable evidence must remain a draft");
    assert.equal(release.author?.id, ownerId);
    assert.equal(release.target_commitish, input.sourceSha);
    assert.equal(release.assets?.length, 1, "Unexpected draft release contents");
    const asset = release.assets[0];
    assert.equal(asset.id, input.draftAssetId);
    assert.equal(asset.name, "fw-stable-evidence.zip");
    assert.equal(asset.state, "uploaded");
    assert.equal(asset.uploader?.id, ownerId);
    assert.equal(asset.digest, "sha256:" + input.archiveSha256);
    return asset;
  }

  stage("source workflow artifact and provenance");
  const bytes = await readArchive(path + "/zip", artifact.size_in_bytes, publicStable ? maxProof : maxArchive);
  verifyAppRcSource(input, { main, pulls, pull, reviews, ci, prepare, acceptanceRun, artifact, bytes }, selection);
  let archive;
  if (publicStable) {
    stage("public source proof");
    const proof = inspect(bytes, "public-source");
    assert.deepEqual(proof, { schemaVersion: 1, sourceSha: input.sourceSha, sourceDigest: proof.sourceDigest,
      acceptanceRunId: String(input.acceptanceRunId) });
    assert.match(proof.sourceDigest, hash);
    let sealed;
    if (environmentEvidence) {
      stage("sealed environment evidence");
      assert.equal(typeof loadEnvironmentArchive, "function");
      sealed = loadEnvironmentArchive();
      assert.ok(Buffer.isBuffer(sealed) && sealed.length > 0 && sealed.length <= maxArchive);
    } else {
      stage("owner draft release metadata");
      const asset = await draftAsset();
      stage("private draft asset download");
      sealed = await readArchive("/releases/assets/" + asset.id, asset.size, maxArchive, "application/octet-stream");
    }
    assert.equal(digest(sealed), input.archiveSha256, "Stable evidence archive digest differs");
    stage("private draft archive");
    archive = inspect(sealed, "stable-draft");
    assert.equal(archive.acceptance.sourceDigest, proof.sourceDigest, "Evidence differs from the verified source");
    archive.manifest = {
      schemaVersion: 1, sourceSha: input.sourceSha, channel: "stable", selection: "all",
      acceptanceRunId: String(input.acceptanceRunId), acceptanceDigest: input.acceptanceDigest,
      artifacts: archive.candidate.packages,
    };
  } else {
    archive = inspect(bytes, selection);
  }
  stage("acceptance and package inventory");
  const { manifest, acceptance, evidence, packages, candidate } = archive;
  verifyAcceptance(input, acceptance, evidence, selection);
  if (selection === 'ai') verifyAiProductAcceptance(input, acceptance, manifest, candidate);
  if (selection === 'all') verifyStableConsumer(input, acceptance, manifest, candidate);
  assert.equal(Object.keys(packages).length, manifest.artifacts.length);
  assert.ok(manifest.artifacts.every(item => Object.hasOwn(packages, item.file)));
  const archives = new Map(manifest.artifacts.map(({ file }) => [file, {
    metadata: packages[file].metadata, bytes: Buffer.from(packages[file].bytes, "base64"),
  }]));
  await verifyAppRcPackages(input, manifest, name => archives.get(name), selection);
  async function recheck() {
    const [after, ciAfter, prepareAfter, acceptAfter] = await Promise.all([
      get("/commits/main"), get(`/actions/runs/${input.ciRunId}`),
      get(`/actions/runs/${input.prepareRunId}`), get(`/actions/runs/${input.acceptanceRunId}`),
    ]);
    assert.equal(after.sha, input.sourceSha, "FW main moved during verification");
    if (publicStable) {
      const [branch, currentRepository] = await Promise.all([get("/branches/main"), get(""), environmentEvidence ? undefined : draftAsset()]);
      assert.equal(branch.protected, true);
      assert.equal(currentRepository.visibility, "public");
    }
    for (const [latest, attempt] of [[ciAfter, input.ciRunAttempt], [prepareAfter, input.prepareRunAttempt],
      [acceptAfter, input.acceptanceRunAttempt]]) {
      assert.equal(latest.run_attempt, attempt, "Evidence was rerun during verification");
      assert.equal(latest.conclusion, "success");
    }
  }
  stage("source and evidence recheck");
  await recheck();
  const artifacts = manifest.artifacts.map(item => ({ ...item, ...archives.get(item.file) }));
  return { artifacts, recheck };
}

export function verifyFrameworkRc(selection, text, requestDigest, token, request = fetch) {
  assert.ok(["app", "ai"].includes(selection));
  return verifyFrameworkArchive(selection, text, requestDigest, token, request);
}

export function verifyAppRc(text, requestDigest, token, request = fetch) {
  return verifyFrameworkRc("app", text, requestDigest, token, request);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyAppRc(process.env.FW_APP_RC_REQUEST, process.env.REQUEST_SHA256, process.env.FW_RELEASE_PROVENANCE_TOKEN);
    console.log("Approved App RC source, acceptance evidence and both packages verified. No registry write was performed.");
  } catch {
    // Private API evidence, signed URLs and archive contents stay out of public logs.
    console.error("App RC verification failed. Review the private request, source checks and credential.");
    process.exitCode = 1;
  }
}
