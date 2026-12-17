import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { checkPrivateArtifact } from "./check-private-artifact.mjs";

const archive = new Uint8Array([80, 75, 1, 2]);
const config = { repository: "test-org/test-repo", runId: 1, artifactId: 2,
  sourceSha: "1".repeat(40), archiveSha256: createHash("sha256").update(archive).digest("hex") };
const tokens = { workflow: "workflow-fixture", scoped: "scoped-fixture" };
const meta = { id: config.artifactId, workflow_run: { id: config.runId, head_sha: config.sourceSha },
  expired: false, digest: "sha256:" + config.archiveSha256, size_in_bytes: archive.length };

function server({ status = 404, artifact = meta, body = archive } = {}) {
  return async (path, options) => {
    if (path instanceof URL) {
      assert.equal(options.headers, undefined);
      assert.equal(options.redirect, "error");
      assert.equal(path.hostname, "files.example");
      return new Response(body);
    }
    assert.equal(options.redirect, "manual");
    if (options.headers.Authorization === "Bearer " + tokens.workflow) return new Response(null, { status });
    assert.equal(options.headers.Authorization, "Bearer " + tokens.scoped);
    if (path.endsWith("/zip")) return Response.redirect("https://files.example/fixture", 302);
    return Response.json(artifact);
  };
}

test("verifies the downloaded bytes and withholds the credential from the file host", async () => {
  await checkPrivateArtifact(config, tokens, server());
});

test("rejects when the control repo token can read the private evidence", async () => {
  await assert.rejects(checkPrivateArtifact(config, tokens, server({ status: 200 })), /private-access denial/);
});

test("rejects substituted artifact provenance and modified contents", async () => {
  await assert.rejects(checkPrivateArtifact(config, tokens, server({
    artifact: { ...meta, workflow_run: { id: 9, head_sha: config.sourceSha } },
  })), /metadata did not match/);
  await assert.rejects(checkPrivateArtifact(config, tokens, server({
    body: new Uint8Array([0, 0, 0, 0]),
  })), /digest did not match/);
});
