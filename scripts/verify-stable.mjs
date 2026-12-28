import { readStableEvidenceSecrets } from "./stable-evidence-secrets.mjs";
import { assertApprovedPublication } from "./publish-app-rc.mjs";
import { verifyFrameworkArchive } from "./verify-app-rc.mjs";
import { assertPackageSource, publishToRegistry } from "./registry-app-rc.mjs";

const mode = process.argv[2];
let writing = false;
let stage = "initial native approval";
try {
  if (process.argv.length !== 3 || !["--verify-only", "--publish"].includes(mode)) throw Error("Unknown stable release mode");
  const approval = () => assertApprovedPublication(process.env, fetch, "all");
  await approval();
  const { artifacts, recheck } = await verifyFrameworkArchive("all", process.env.FW_STABLE_REQUEST,
    process.env.REQUEST_SHA256, process.env.FW_RELEASE_PROVENANCE_TOKEN, fetch, value => { stage = value; },
    () => readStableEvidenceSecrets(process.env));
  stage = "approved package sources";
  assertPackageSource(artifacts, "all");
  stage = "native approval recheck";
  await approval();
  if (mode === "--publish") {
    writing = true;
    await publishToRegistry(artifacts, process.env.FW_STABLE_PACKAGES_TOKEN,
      () => Promise.all([approval(), recheck()]), "all");
    console.log("Four approved private stable packages published and registry receipts verified.");
  } else {
    console.log("Stable approval, source, package acceptance and four private packages verified. Real platform acceptance follows the vxtpl production deployment.");
  }
} catch (error) {
  const status = error?.cause?.httpStatus;
  const http = Number.isInteger(status) && status >= 400 && status <= 599 ? ` (HTTP ${status})` : "";
  console.error(writing ? "Stable registry phase stopped. Confirm the cohort state and dispatch the same sealed request for a fresh approval."
    : `Stable verification stopped at ${stage}${http} before any registry write.`);
  process.exitCode = 1;
}
