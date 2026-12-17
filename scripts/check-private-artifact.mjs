import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const maxBytes = 16 * 1024 * 1024;
const sha256 = /^[0-9a-f]{64}$/;
const sha = /^[0-9a-f]{40}$/;
const repository = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const positiveId = value => Number.isSafeInteger(value) && value > 0;

function requireCheck(condition, message) {
  if (!condition) throw new Error(message);
}

/** Read a private test artifact without extracting, printing, or retaining it. */
export async function checkPrivateArtifact(config, tokens, request = fetch) {
  requireCheck(config && repository.test(config.repository) &&
    positiveId(config.runId) && positiveId(config.artifactId) &&
    sha.test(config.sourceSha) && sha256.test(config.archiveSha256),
  "Invalid private artifact fixture.");
  requireCheck(tokens.scoped && (!tokens.workflow || tokens.workflow !== tokens.scoped), "A separate read credential is required.");
  const endpoint = `https://api.github.com/repos/${config.repository}/actions/artifacts/${config.artifactId}`;
  const api = (path, token) => request(path, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
  });
  if (tokens.workflow) {
    const unscoped = await api(endpoint, tokens.workflow);
    requireCheck([403, 404].includes(unscoped.status), "The control workflow token did not return a private-access denial.");
    await unscoped.body?.cancel();
  }

  const response = await api(endpoint, tokens.scoped);
  requireCheck(response.ok, "Private artifact metadata could not be read with the scoped credential.");
  const artifact = await response.json();
  requireCheck(artifact.id === config.artifactId && artifact.workflow_run?.id === config.runId &&
    artifact.workflow_run.head_sha === config.sourceSha && artifact.expired === false &&
    artifact.digest === `sha256:${config.archiveSha256}` && positiveId(artifact.size_in_bytes) &&
    artifact.size_in_bytes <= maxBytes, "Private artifact metadata did not match the fixture.");

  const redirect = await api(endpoint + "/zip", tokens.scoped);
  requireCheck(redirect.status === 302, "GitHub did not issue a temporary artifact download.");
  const location = new URL(redirect.headers.get("location") ?? "");
  requireCheck(location.protocol === "https:" && !location.username && !location.password,
    "Invalid artifact download destination.");
  // The signed download URL carries its own authorization. Do not forward either token.
  const file = await request(location, { redirect: "error", signal: AbortSignal.timeout(30000) });
  requireCheck(file.ok && file.body, "Private artifact download failed.");
  let byteCount = 0;
  const hash = createHash("sha256");
  for await (const chunk of file.body) {
    byteCount += chunk.byteLength;
    requireCheck(byteCount <= artifact.size_in_bytes, "Artifact exceeds its expected size.");
    hash.update(chunk);
  }
  requireCheck(byteCount === artifact.size_in_bytes && hash.digest("hex") === config.archiveSha256,
    "Private artifact digest did not match.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = JSON.parse(process.env.FW_ARTIFACT_PROBE ?? "");
    const tokens = { workflow: process.env.CONTROL_WORKFLOW_TOKEN, scoped: process.env.FW_ARTIFACT_READ_TOKEN };
    requireCheck(tokens.workflow, "The control workflow token is required.");
    await checkPrivateArtifact(config, tokens);
    console.log("The control workflow token was denied. The scoped credential read and verified the private artifact.");
  } catch {
    // Fetch errors can contain signed URLs. Public logs only show a fixed message.
    console.error("Private artifact verification failed. Check the scoped credential and fixture.");
    process.exitCode = 1;
  }
}
