import { readStableEvidenceSecrets, stableEvidenceSecrets } from "./stable-evidence-secrets.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { verifyAppRc, verifyFrameworkArchive, verifyFrameworkRc } from "./verify-app-rc.mjs";
import { stableCategories, stableDeferredAcceptance } from "./rc-pairs.mjs";

const sourceSha = "a".repeat(40), prHeadSha = "b".repeat(40), version = "1.0.0-rc.0";
const evidenceNames = ["frameworkImplementation", "packedConsumers", "productIsolation", "browserServerBoundary", "candidateHostAcceptance"];
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const acceptance = { schemaVersion: 1, sourceSha, sourceDigest: "c".repeat(64), channel: "rc", selection: "app",
  deferredAcceptance: ["figmaParity", "vxtplAcceptance", "realPlatformAcceptance", "userVisualAcceptance"],
  acceptance: Object.fromEntries(evidenceNames.map((name, index) => [name, {
    status: "passed", artifacts: [{ path: `output/release/acceptance/evidence-${index}.json`, sha256: digest(name) }],
  }])) };
const acceptanceDigest = digest(JSON.stringify(acceptance));
const manifest = { schemaVersion: 1, sourceSha, channel: "rc", selection: "app", acceptanceRunId: "13", acceptanceDigest };
const designSystem = "18.0.0-rc.0";
const python = process.platform === "win32" ? "python" : "python3";

function fixtureArchive({ badEvidence = false, extra = false, selection = "app", changedCandidate = false, deferredAcceptance, omittedCategory, draft = false } = {}) {
  const stable = selection === "all";
  const required = stable ? stableCategories : evidenceNames;
  const names = required.filter(name => name !== omittedCategory);
  const source = { ...acceptance, selection, channel: stable ? "stable" : "rc",
    deferredAcceptance: deferredAcceptance ?? (stable ? stableDeferredAcceptance : acceptance.deferredAcceptance),
    acceptance: Object.fromEntries(names.map((name, index) => [name, { status: "passed",
      artifacts: [{ path: `output/release/acceptance/evidence-${index}.json`, sha256: digest(name) }] }])) };
  const release = { ...manifest, selection, channel: source.channel };
  const result = spawnSync(python, ["-c", `
import hashlib, io, json, sys, tarfile, zipfile
data = json.load(sys.stdin)
release = data["manifest"]
release["artifacts"] = []
output = io.BytesIO()
with zipfile.ZipFile(output, "w") as archive:
    groups = ("app", "ai") if release["selection"] == "all" else (release["selection"],)
    for group, suffix in ((group, suffix) for group in groups for suffix in ("", "-server")):
        name = "@vxturestudio/" + group + "-framework" + suffix
        version = data["version"]
        metadata = {"name": name, "version": version, "private": False,
                    "publishConfig": {"registry": "https://npm.pkg.github.com"}}
        if suffix:
            metadata["dependencies"] = {name.removesuffix("-server"): version}
        else:
            metadata["peerDependencies"] = {"@vxture/design-system": data["designSystem"]}
        package = io.BytesIO()
        with tarfile.open(fileobj=package, mode="w:gz") as tar:
            for path, contents in [("package/package.json", json.dumps(metadata)), ("package/dist/index.js", "export {};")]:
                raw = contents.encode()
                info = tarfile.TarInfo(path)
                info.size = len(raw)
                tar.addfile(info, io.BytesIO(raw))
        payload = package.getvalue()
        file = name[1:].replace("/", "-") + "-" + version + ".tgz"
        archive.writestr("accepted-packages/" + file if data["draft"] else file, payload)
        release["artifacts"].append(dict(name=name, version=version, file=file, sha256=hashlib.sha256(payload).hexdigest()))
    if release["selection"] in ("ai", "all"):
        candidate = dict(
            frameworkSha=release["sourceSha"], productSha=data["productSha"],
            scope="synthetic-host-not-production",
            result=dict(scope="synthetic-postgres-not-production", passed=True,
                        typecheck=dict(strict=True, skipLibCheck=False, sourceAliases=False),
                        checks=[dict(passed=True)] * 5, packages=[dict(item) for item in release["artifacts"]]))
        if data["changedCandidate"]:
            candidate["result"]["packages"][0]["sha256"] = "0" * 64
        payload = json.dumps(candidate).encode()
        file = "acceptance/candidate-host-ai.json"
        category = "candidateHostAcceptance"
        if release["selection"] == "all":
            candidate = dict(frameworkSha=release["sourceSha"], productSha=data["productSha"],
                             designSystem=data["designSystem"], passed=True, packages=candidate["result"]["packages"])
            payload = json.dumps(candidate).encode()
            file = "acceptance/stable-consumer.json"
            category = "packedConsumers"
        archive.writestr(file, payload)
        data["acceptance"]["acceptance"][category]["artifacts"].append(
            dict(path="output/release/" + file, sha256=hashlib.sha256(payload).hexdigest()))
        serialized = json.dumps(data["acceptance"], separators=(",", ":")).encode()
        release["acceptanceDigest"] = hashlib.sha256(serialized).hexdigest()
        print(release["acceptanceDigest"], file=sys.stderr)
    if not data["draft"]:
        archive.writestr("manifest.json", json.dumps(release))
    archive.writestr("acceptance.json", json.dumps(data["acceptance"]))
    for index, evidence in enumerate(data["evidenceNames"]):
        archive.writestr(f"acceptance/evidence-{index}.json", "changed" if data["badEvidence"] and index == 0 else evidence)
    if data["extra"]:
        archive.writestr("private-log.txt", "outside release inventory")
sys.stdout.buffer.write(output.getvalue())
`], { input: JSON.stringify({ acceptance: source, evidenceNames: names, manifest: release,
    version: stable ? "1.0.0" : version, designSystem: stable ? "18.0.0" : designSystem,
    badEvidence, extra, changedCandidate, draft, productSha: "d".repeat(40) }) });
  assert.equal(result.status, 0, String(result.stderr));
  if (selection !== "app") return { bytes: result.stdout, digest: String(result.stderr).trim() };
  return result.stdout;
}

function mock(archive, { drift = false, selection = "app", digestOfAcceptance = acceptanceDigest, productSha = "d".repeat(40), wrongPreparation = false, publicSource } = {}) {
  const input = { sourceSha, prHeadSha, version, designSystem, archiveSha256: digest(archive),
    acceptanceDigest: digestOfAcceptance, ciRunId: 11, ciRunAttempt: 1, prepareRunId: 12, prepareRunAttempt: 1,
    acceptanceRunId: 13, acceptanceRunAttempt: 1, artifactId: 14 };
  if (selection === "ai") Object.assign(input, { selection, productSha });
  const stable = selection === "all";
  if (stable) Object.assign(input, { selection, channel: "stable", productSha, version: "1.0.0", designSystem: "18.0.0" });
  if (publicSource) Object.assign(input, {
    sourceVisibility: "public", sourceProofSha256: digest(publicSource.proof),
    ...(publicSource.environment ? { evidenceTransport: "environment" } : { draftReleaseId: 15, draftAssetId: 16 }),
  });
  const prepareJob = stable && !wrongPreparation ? "prepare-stable" : "prepare-" + (wrongPreparation ? "app" : selection) + "-rc";
  const repo = { full_name: "VXTURESTUDIO/vxture-framework" };
  const owner = { type: "User", id: 163819449 };
  const pull = { number: 1, state: "closed", merged: true, merge_commit_sha: sourceSha, head: { sha: prHeadSha },
    base: { ref: "main", repo }, user: owner, merged_by: owner };
  const green = { status: "completed", conclusion: "success" };
  const runs = {
    11: ["ci.yml", "push", "quality-gate"],
    12: [prepareJob + ".yml", "workflow_dispatch", prepareJob],
    13: stable ? ["pl-final-validation.yml", "workflow_dispatch", publicSource ? "isolated-acceptance" : "stable-acceptance"] : ["rc-validation.yml", "workflow_dispatch", "acceptance"],
  };
  const fixture = {
    "": { ...repo, private: !publicSource, visibility: publicSource ? "public" : "private", default_branch: "main" },
    "/branches/main": { protected: true },
    [`/commits/${sourceSha}/pulls?per_page=100`]: [pull],
    "/pulls/1": pull,
    "/pulls/1/reviews?per_page=100": [],
    "/actions/artifacts/14": { id: 14, name: (publicSource ? "fw-stable-source-" : stable ? "fw-stable-" : "fw-" + selection + "-rc-") + sourceSha,
      size_in_bytes: (publicSource?.proof ?? archive).length,
      digest: "sha256:" + (publicSource ? input.sourceProofSha256 : input.archiveSha256), expired: false, workflow_run: { id: 12, head_sha: sourceSha } },
  };
  for (const [id, [path, event, name]] of Object.entries(runs)) {
    fixture[`/actions/runs/${id}`] = { ...green, id: Number(id), run_attempt: 1, head_branch: "main",
      head_sha: sourceSha, repository: repo, head_repository: repo, path: ".github/workflows/" + path, event };
    fixture[`/actions/runs/${id}/attempts/1/jobs?per_page=100`] = { total_count: 1, jobs: [{ name, ...green }] };
  }
  let mainReads = 0;
  const fetch = async (url, options) => {
    if (url instanceof URL) {
      assert.equal(options.headers, undefined);
      assert.equal(options.redirect, "error");
      return new Response(publicSource?.proof ?? archive);
    }
    const path = url.slice(("https://api.github.com/repos/" + repo.full_name).length);
    if (publicSource && path === "/releases/15" && !options.headers) {
      return new Response(null, { status: publicSource.exposed ? 200 : 404 });
    }
    assert.equal(options.headers.Authorization, "Bearer fixture-token");
    if (publicSource && path === "/releases/15") {
      if (publicSource.draftStatus) return new Response(null, { status: publicSource.draftStatus });
      return Response.json({ id: 15, draft: !publicSource.published, author: owner, target_commitish: sourceSha,
        assets: [{ id: 16, name: "fw-stable-evidence.zip", state: "uploaded", uploader: owner,
          size: archive.length, digest: "sha256:" + input.archiveSha256 }] });
    }
    if (publicSource && path === "/releases/assets/16") {
      assert.equal(options.headers.Accept, "application/octet-stream");
      return new Response(archive);
    }
    if (path === "/commits/main") {
      mainReads++;
      return Response.json({ sha: drift && mainReads > 1 ? prHeadSha : sourceSha });
    }
    if (path === "/actions/artifacts/14/zip") {
      assert.equal(options.redirect, "manual");
      return Response.redirect("https://files.example/private", 302);
    }
    assert.ok(Object.hasOwn(fixture, path));
    return Response.json(fixture[path]);
  };
  const text = JSON.stringify(input);
  return { text, fetch };
}

test("checks exact approval, private evidence and both packaged files", async () => {
  const { text, fetch } = mock(fixtureArchive());
  await verifyAppRc(text, digest(text), "fixture-token", fetch);
  await assert.rejects(verifyAppRc(text + " ", digest(text), "fixture-token", fetch), /approval does not match/);
});

test("stable accepts four exact consumer tarballs and refuses changed evidence or RC provenance", async () => {
  const verify = (archive, options = {}) => {
    const { text, fetch } = mock(archive.bytes, { selection: "all", digestOfAcceptance: archive.digest, ...options });
    return verifyFrameworkArchive("all", text, digest(text), "fixture-token", fetch);
  };
  const archive = fixtureArchive({ selection: "all" });
  assert.equal((await verify(archive)).artifacts.length, 4);
  await assert.rejects(verify(archive, { wrongPreparation: true }));
  await assert.rejects(verify(archive, { productSha: "0".repeat(40) }));
  await assert.rejects(verify(fixtureArchive({ selection: "all", changedCandidate: true })));
  await assert.rejects(verify(fixtureArchive({ selection: "all", badEvidence: true })));
  for (const deferral of [[], ["realPlatformAcceptance", "userVisualAcceptance"]]) {
    await assert.rejects(verify(fixtureArchive({ selection: "all", deferredAcceptance: deferral })));
  }
  for (const category of ["vxtplAcceptance", "userVisualAcceptance", "figmaParity"]) {
    await assert.rejects(verify(fixtureArchive({ selection: "all", omittedCategory: category })));
  }
});

function proofArchive(sourceDigest = acceptance.sourceDigest) {
  const result = spawnSync(python, ["-c",
    "import io,sys,zipfile; buffer=io.BytesIO(); z=zipfile.ZipFile(buffer,'w'); z.writestr('source-proof.json',sys.stdin.read()); z.close(); sys.stdout.buffer.write(buffer.getvalue())",
  ], { input: JSON.stringify({ schemaVersion: 1, sourceSha, sourceDigest, acceptanceRunId: "13" }) });
  assert.equal(result.status, 0);
  return result.stdout;
}

test("public FW accepts a protected source proof and refuses exposed or substituted draft archives", async () => {
  const draft = fixtureArchive({ selection: "all", draft: true });
  const verify = (options, archive = draft, stage) => {
    const fixture = mock(archive.bytes, { selection: "all", digestOfAcceptance: archive.digest,
      publicSource: { proof: proofArchive(), ...options } });
    return verifyFrameworkArchive("all", fixture.text, digest(fixture.text), "fixture-token", fixture.fetch, stage);
  };
  const result = await verify();
  assert.equal(result.artifacts.length, 4);
  await result.recheck();
  await assert.rejects(verify({ exposed: true }), /accessible anonymously/);
  await assert.rejects(verify({ published: true }), /must remain a draft/);
  let currentStage;
  await assert.rejects(verify({ draftStatus: 404 }, draft, stage => { currentStage = stage; }), error => {
    assert.equal(currentStage, "owner draft release metadata");
    assert.deepEqual(error.cause, { httpStatus: 404 });
    return true;
  });
  await assert.rejects(verify({ proof: proofArchive("0".repeat(64)) }), /differs from the verified source/);
  await assert.rejects(verify({}, fixtureArchive({ selection: "all" })), /Archive inspection failed/);
});

test("protected environment evidence verifies the same stable ZIP without calling the draft API", async () => {
  const draft = fixtureArchive({ selection: "all", draft: true });
  const fixture = mock(draft.bytes, { selection: "all", digestOfAcceptance: draft.digest,
    publicSource: { proof: proofArchive(), environment: true } });
  const request = (url, options) => {
    assert.ok(!String(url).includes("/releases/"));
    return fixture.fetch(url, options);
  };
  const env = Object.fromEntries(stableEvidenceSecrets(draft.bytes));
  const load = () => readStableEvidenceSecrets(env);
  const verify = reader => verifyFrameworkArchive("all", fixture.text, digest(fixture.text),
    "fixture-token", request, undefined, reader);
  const result = await verify(load);
  assert.equal(result.artifacts.length, 4);
  assert.deepEqual(env, {});
  await result.recheck();
  await assert.rejects(verify(() => Buffer.from("changed")), /archive digest differs/);
  await assert.rejects(verify(), /function/);

  const source = Buffer.alloc(393_478, 17);
  const pieces = stableEvidenceSecrets(source);
  assert.equal(pieces.length, 12);
  assert.deepEqual(readStableEvidenceSecrets(Object.fromEntries(pieces)), source);
  assert.throws(() => readStableEvidenceSecrets(Object.fromEntries(pieces.filter((_, index) => index !== 3))), /missing or out of order/);
  assert.throws(() => stableEvidenceSecrets(Buffer.alloc(405_001)), /handoff limit/);
});

test("rejects stale source, extra files and a changed evidence payload", async () => {
  for (const [archive, options] of [
    [fixtureArchive(), { drift: true }],
    [fixtureArchive({ extra: true }), {}],
    [fixtureArchive({ badEvidence: true }), {}],
  ]) {
    const { text, fetch } = mock(archive, options);
    await assert.rejects(verifyAppRc(text, digest(text), "fixture-token", fetch));
  }
});

test("AI accepts its exact PostgreSQL candidate and refuses substituted requests, jobs and tarballs", async () => {
  const archive = fixtureArchive({ selection: "ai" });
  const options = { selection: "ai", digestOfAcceptance: archive.digest };
  const valid = mock(archive.bytes, options);
  const verified = await verifyFrameworkRc("ai", valid.text, digest(valid.text), "fixture-token", valid.fetch);
  assert.deepEqual(verified.artifacts.map(item => item.name),
    ["@vxturestudio/ai-framework", "@vxturestudio/ai-framework-server"]);
  await assert.rejects(verifyAppRc(valid.text, digest(valid.text), "fixture-token", valid.fetch));

  for (const mismatch of [{ productSha: "e".repeat(40) }, { wrongPreparation: true }]) {
    const fixture = mock(archive.bytes, { ...options, ...mismatch });
    await assert.rejects(verifyFrameworkRc("ai", fixture.text, digest(fixture.text), "fixture-token", fixture.fetch));
  }
  const wrong = fixtureArchive({ selection: "ai", changedCandidate: true });
  const fixture = mock(wrong.bytes, { ...options, digestOfAcceptance: wrong.digest });
  await assert.rejects(verifyFrameworkRc("ai", fixture.text, digest(fixture.text), "fixture-token", fixture.fetch));
  const app = mock(fixtureArchive(), { ...options, digestOfAcceptance: acceptanceDigest });
  await assert.rejects(verifyFrameworkRc("ai", app.text, digest(app.text), "fixture-token", app.fetch));
});
