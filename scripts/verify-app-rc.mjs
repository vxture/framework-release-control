import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { releaseScope, stableCategories, stableDeferredAcceptance } from "./rc-pairs.mjs";
import { verifyAppRcPackages, verifyAppRcSource } from "./app-rc-evidence.mjs";

const source = "VXTURESTUDIO/vxture-framework";
const endpoint = `https://api.github.com/repos/${source}`;
const maxArchive = 32 * 1024 * 1024;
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

export async function verifyFrameworkArchive(selection, text, requestDigest, token, request = fetch) {
  releaseScope(selection);
  const input = approvedRequest(text, requestDigest, selection);
  assert.ok(token);
  const api = (path, redirect = "error") => request(endpoint + path, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28" },
    redirect, signal: AbortSignal.timeout(15000),
  });
  const get = async path => {
    const result = await api(path);
    assert.ok(result.ok, "Private evidence API request failed");
    assert.ok(!result.headers.get("link")?.includes('rel="next"'), "Incomplete private evidence response");
    return result.json();
  };
  const run = async (id, attempt) => {
    const [latest, response] = await Promise.all([get(`/actions/runs/${id}`),
      get(`/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`)]);
    assert.equal(response.total_count, response.jobs.length, "Incomplete workflow jobs");
    return { ...latest, jobs: response.jobs };
  };
  const path = `/actions/artifacts/${input.artifactId}`;
  const [repository, main, pulls, ci, prepare, acceptanceRun, artifact] = await Promise.all([
    get(""), get("/commits/main"), get(`/commits/${input.sourceSha}/pulls?per_page=100`),
    run(input.ciRunId, input.ciRunAttempt), run(input.prepareRunId, input.prepareRunAttempt),
    run(input.acceptanceRunId, input.acceptanceRunAttempt), get(path),
  ]);
  assert.equal(repository.private, true);
  assert.equal(repository.full_name?.toLowerCase(), source.toLowerCase());
  assert.equal(repository.default_branch, "main");
  assert.equal(main.sha, input.sourceSha, "FW main changed");
  const associated = pulls.filter(item => item.merge_commit_sha === input.sourceSha && item.base?.ref === "main");
  assert.equal(associated.length, 1, "Exact main requires one merged PR");
  const pr = associated[0].number;
  assert.ok(integer(pr));
  const [pull, reviews] = await Promise.all([get(`/pulls/${pr}`), get(`/pulls/${pr}/reviews?per_page=100`)]);
  assert.ok(integer(artifact.size_in_bytes) && artifact.size_in_bytes <= maxArchive);
  assert.equal(artifact.digest, `sha256:${input.archiveSha256}`);
  const redirect = await api(path + "/zip", "manual");
  assert.equal(redirect.status, 302);
  const download = new URL(redirect.headers.get("location") ?? "");
  assert.ok(download.protocol === "https:" && !download.username && !download.password);
  const file = await request(download, { redirect: "error", signal: AbortSignal.timeout(30000) });
  assert.ok(file.ok && file.body);
  const chunks = [];
  let count = 0;
  for await (const chunk of file.body) {
    count += chunk.byteLength;
    assert.ok(count <= artifact.size_in_bytes, "Archive exceeds the declared size");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, count);
  verifyAppRcSource(input, { main, pulls, pull, reviews, ci, prepare, acceptanceRun, artifact, bytes }, selection);
  const { manifest, acceptance, evidence, packages, candidate } = inspect(bytes, selection);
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
    for (const [latest, attempt] of [[ciAfter, input.ciRunAttempt], [prepareAfter, input.prepareRunAttempt],
      [acceptAfter, input.acceptanceRunAttempt]]) {
      assert.equal(latest.run_attempt, attempt, "Evidence was rerun during verification");
      assert.equal(latest.conclusion, "success");
    }
  }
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
