import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { rcPair, releaseScope } from "./rc-pairs.mjs";
import { verifyFrameworkRc } from "./verify-app-rc.mjs";
import { assertInitialRcPair, publishToRegistry } from "./registry-app-rc.mjs";

const repo = "vxture/framework-release-control";
const maintainer = "163819449";

export async function assertApprovedPublication(env, request = fetch, selection = "app") {
  const scope = releaseScope(selection);
  const workflow = ".github/workflows/" + scope.publishJob + ".yml";
  if (selection === "all") assert.equal(env.GITHUB_JOB, scope.publishJob);
  assert.equal(env.GITHUB_ACTIONS, "true");
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(env.GITHUB_REF_PROTECTED, "true");
  assert.equal(env.GITHUB_WORKFLOW_REF, repo + "/" + workflow + "@refs/heads/main");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_ACTOR_ID, maintainer);
  assert.equal(env.GITHUB_RUN_ATTEMPT, "1", "Publication retries require new review");
  assert.match(env.GITHUB_RUN_ID ?? "", /^[1-9]\d*$/);
  assert.match(env.GITHUB_SHA ?? "", /^[a-f0-9]{40}$/);
  assert.ok(env.CONTROL_READ_TOKEN);
  async function get(path) {
    const response = await request("https://api.github.com/repos/" + repo + path, {
      headers: { Authorization: "Bearer " + env.CONTROL_READ_TOKEN, Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28" },
      redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new Error("Control source or approval could not be verified", { cause: { httpStatus: response.status } });
    }
    return response.json();
  }
  const [main, approvals, environment] = await Promise.all([
    get("/commits/main"), get("/actions/runs/" + env.GITHUB_RUN_ID + "/approvals"),
    get("/environments/package-release"),
  ]);
  assert.equal(main.sha, env.GITHUB_SHA, "Control main changed since dispatch");
  assert.equal(environment.name, "package-release");
  assert.equal(environment.can_admins_bypass, false);
  assert.equal(environment.deployment_branch_policy?.protected_branches, true);
  const rule = environment.protection_rules?.find(item => item.type === "required_reviewers");
  assert.equal(rule?.prevent_self_review, false);
  assert.deepEqual(rule.reviewers.map(item => [item.type, item.reviewer.id]), [["User", Number(maintainer)]]);
  const reviews = approvals.filter(item => item.environments?.some(value => value.name === "package-release"));
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].state, "approved");
  assert.equal(reviews[0].user?.id, Number(maintainer));
}

export async function runApprovedPublication(selection, env, args) {
  const { label } = rcPair(selection);
  const prefix = "FW_" + selection.toUpperCase() + "_RC";
  let writing = false;
  try {
    assert.equal(args.length, 1);
    assert.ok(["--verify-only", "--publish"].includes(args[0]));
    await assertApprovedPublication(env, fetch, selection);
    const { artifacts, recheck } = await verifyFrameworkRc(selection,
      env[prefix + '_REQUEST'], env.REQUEST_SHA256, env.FW_RELEASE_PROVENANCE_TOKEN);
    assertInitialRcPair(artifacts, selection);
    if (args[0] === "--publish") {
      writing = true;
      await publishToRegistry(artifacts, env[prefix + '_PACKAGES_TOKEN'], async () => {
        await Promise.all([assertApprovedPublication(env, fetch, selection), recheck()]);
      }, selection);
      console.log("The approved private " + label + " RC pair was published and both registry receipts verified.");
    } else {
      console.log("Approval, source, package provenance and intended package names verified. No registry write was performed.");
    }
  } catch {
    console.error(writing
      ? label + " RC registry phase stopped. Reconcile both private package records before any new dispatch."
      : label + " RC preparation stopped before registry writes. Check the approval, private request and source evidence.");
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runApprovedPublication("app", process.env, process.argv.slice(2));
}
