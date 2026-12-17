import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { verifyAppRc } from "./verify-app-rc.mjs";
import { assertInitialAppPair, publishToRegistry } from "./registry-app-rc.mjs";

const repo = "vxture/framework-release-control";
const workflow = ".github/workflows/publish-app-rc.yml";
const maintainer = "163819449";

export async function assertApprovedPublication(env, request = fetch) {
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
    assert.ok(response.ok, "Control source or approval could not be verified");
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env;
  const args = process.argv.slice(2);
  let writing = false;
  try {
    assert.equal(args.length, 1);
    assert.ok(["--verify-only", "--publish"].includes(args[0]));
    await assertApprovedPublication(env);
    const { artifacts, recheck } = await verifyAppRc(
      env.FW_APP_RC_REQUEST, env.REQUEST_SHA256, env.FW_RELEASE_PROVENANCE_TOKEN);
    assertInitialAppPair(artifacts);
    if (args[0] === "--publish") {
      writing = true;
      await publishToRegistry(artifacts, env.FW_APP_RC_PACKAGES_TOKEN, async () => {
        await Promise.all([assertApprovedPublication(env), recheck()]);
      });
      console.log("The approved private App RC pair was published and both registry receipts verified.");
    } else {
      console.log("Approval, source, package provenance and registry targets verified. No registry write was performed.");
    }
  } catch {
    console.error(writing
      ? "App RC registry phase stopped. Reconcile both private package records before any new dispatch."
      : "App RC preparation stopped before registry writes. Check the approval, private request and source evidence.");
    process.exitCode = 1;
  }
}
