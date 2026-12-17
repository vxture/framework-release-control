import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { verifyAppRc } from "./verify-app-rc.mjs";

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

function fixtureArchive({ badEvidence = false, extra = false } = {}) {
  const result = spawnSync(python, ["-c", `
import hashlib, io, json, sys, tarfile, zipfile
data = json.load(sys.stdin)
release = data["manifest"]
release["artifacts"] = []
output = io.BytesIO()
with zipfile.ZipFile(output, "w") as archive:
    for suffix in ("", "-server"):
        name = "@vxturestudio/app-framework" + suffix
        version = data["version"]
        metadata = {"name": name, "version": version, "private": False,
                    "publishConfig": {"registry": "https://npm.pkg.github.com"}}
        if suffix:
            metadata["dependencies"] = {"@vxturestudio/app-framework": version}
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
        archive.writestr(file, payload)
        release["artifacts"].append(dict(name=name, version=version, file=file, sha256=hashlib.sha256(payload).hexdigest()))
    archive.writestr("manifest.json", json.dumps(release))
    archive.writestr("acceptance.json", json.dumps(data["acceptance"]))
    for index, evidence in enumerate(data["evidenceNames"]):
        archive.writestr(f"acceptance/evidence-{index}.json", "changed" if data["badEvidence"] and index == 0 else evidence)
    if data["extra"]:
        archive.writestr("private-log.txt", "outside release inventory")
sys.stdout.buffer.write(output.getvalue())
`], { input: JSON.stringify({ acceptance, evidenceNames, manifest, version, designSystem, badEvidence, extra }) });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
}

function mock(archive, { drift = false } = {}) {
  const input = { sourceSha, prHeadSha, version, designSystem, archiveSha256: digest(archive),
    acceptanceDigest, ciRunId: 11, ciRunAttempt: 1, prepareRunId: 12, prepareRunAttempt: 1,
    acceptanceRunId: 13, acceptanceRunAttempt: 1, artifactId: 14 };
  const repo = { full_name: "VXTURESTUDIO/vxture-framework" };
  const owner = { type: "User", id: 163819449 };
  const pull = { number: 1, state: "closed", merged: true, merge_commit_sha: sourceSha, head: { sha: prHeadSha },
    base: { ref: "main", repo }, user: owner, merged_by: owner };
  const green = { status: "completed", conclusion: "success" };
  const runs = {
    11: ["ci.yml", "push", "quality-gate"],
    12: ["prepare-app-rc.yml", "workflow_dispatch", "prepare-app-rc"],
    13: ["rc-validation.yml", "workflow_dispatch", "acceptance"],
  };
  const fixture = {
    "": { ...repo, private: true, default_branch: "main" },
    [`/commits/${sourceSha}/pulls?per_page=100`]: [pull],
    "/pulls/1": pull,
    "/pulls/1/reviews?per_page=100": [],
    "/actions/artifacts/14": { id: 14, name: "fw-app-rc-" + sourceSha, size_in_bytes: archive.length,
      digest: "sha256:" + input.archiveSha256, expired: false, workflow_run: { id: 12, head_sha: sourceSha } },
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
      return new Response(archive);
    }
    assert.equal(options.headers.Authorization, "Bearer fixture-token");
    const path = url.slice(("https://api.github.com/repos/" + repo.full_name).length);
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
