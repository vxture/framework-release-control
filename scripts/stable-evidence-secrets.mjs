import assert from "node:assert/strict";

const pieceLimit = 33_750;
const names = Array.from({ length: 12 }, (_, index) => "FW_STABLE_EVIDENCE_" + String(index + 1).padStart(2, "0"));

export function stableEvidenceSecrets(bytes) {
  assert.ok(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= names.length * pieceLimit,
    "Stable evidence exceeds the protected environment handoff limit");
  return names.slice(0, Math.ceil(bytes.length / pieceLimit)).map((name, index) => [
    name, bytes.subarray(index * pieceLimit, (index + 1) * pieceLimit).toString("base64"),
  ]);
}

export function readStableEvidenceSecrets(env) {
  const chunks = names.map(name => {
    const value = env[name] ?? "";
    delete env[name];
    assert.ok(value.length <= 45_000 && value.length % 4 === 0, "Invalid stable evidence secret size");
    const bytes = Buffer.from(value, "base64");
    assert.ok(bytes.toString("base64") === value, "Invalid stable evidence secret encoding");
    return bytes;
  });
  const data = Buffer.concat(chunks);
  const canonical = stableEvidenceSecrets(data);
  assert.ok(chunks.every((chunk, index) => chunk.toString("base64") === (canonical[index]?.[1] ?? "")),
    "Stable evidence secrets are missing or out of order");
  return data;
}
