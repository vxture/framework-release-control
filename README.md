# framework-release-control

This repository hosts the approval workflow for Framework package releases.
It contains public workflow code and contains no Framework source or packages.

The approval smoke workflow checks that GitHub waits for the configured human
reviewer before running its release-environment job. The workflow uses no
private inputs or credentials and has no package permissions.

The private artifact smoke workflow runs on protected main after environment
approval. It compares the control workflow token with a repository-scoped
read credential, then verifies the downloaded bytes in memory. Its two
environment secrets are a fine-grained token with Actions read access to
the source repository and a private fixture selecting the artifact and its
expected SHA-256. Logs contain only a fixed success or failure message.

`scripts/app-rc-evidence.mjs` validates the proposed App RC release format.
It requires an exact merged FW main commit, its successful CI and preparation
runs, the approved archive digest and an acceptance-bound pair of tarballs.
FW review workflow artifacts are rejected. The validator runs in tests and
is used by the App RC verification workflow on protected main.

`verify-app-rc` requires environment approval and verifies a private request
whose SHA-256 is the dispatch input. Store the exact request JSON in
`package-release` as `FW_APP_RC_REQUEST`. Its fields are sourceSha, prHeadSha,
version, designSystem, archiveSha256, artifactId, ciRunId, ciRunAttempt,
prepareRunId, prepareRunAttempt, acceptanceRunId, acceptanceRunAttempt and
acceptanceDigest. Run and artifact IDs and attempts are positive integers.
The separate environment secret `FW_RELEASE_PROVENANCE_TOKEN` needs Actions,
Contents and Pull requests read access on the single FW source repository.
The verification workflow processes the ZIP and package inventories in
memory, checks current main again and publishes a fixed log receipt.

`publish-app-rc` prepares the first App RC registry release from the same
private request. The dispatch defaults to an approval-gated verification
of the exact source, evidence, tarballs and package destinations. With
`publish=true`, the maintainer separately approves the write run and the
job verifies that approval before using `FW_APP_RC_PACKAGES_TOKEN`. This
environment secret uses a short-lived classic token for the maintainer
with GitHub Packages write access. GitHub Packages token access follows
the account's package permissions. The workflow token itself has read
permissions for Actions and Contents.

The workflow checks the registry credential against the private canary
and confirms both App package names are unoccupied. It publishes core
first, verifies its private visibility, integrity, repository association
and `rc` tag, then repeats those checks for the server package. This workflow
is for the first App RC pair. In the event of an uncertain or partial write,
reconcile both package records privately. Any recovery needs a separate
review. Registry output stays private, and the host deletes the temporary
package files and npm cache. An approval-bound write runs once.

The registry canary workflow uses a separate approval environment. After
approval, its short-lived package credential creates a private synthetic
package and verifies the package visibility and registry integrity. A separate
job with the control repository's workflow token checks that it cannot add
a version. The canary has no Framework code or dependencies.
Release approval and artifact verification for Vxture Framework

## AI RC candidate

`publish-ai-rc` prepares and verifies the first private AI pair using
`FW_AI_RC_REQUEST`. Its JSON uses the App request fields plus
`selection: "ai"` and `productSha`, the exact vxtpl main commit used for
the PostgreSQL candidate check. Verification checks the private
`prepare-ai-rc` run, the ordered AI archive set, and both tarball digests
recorded during the product acceptance. The workflow defaults to verify-only
and requires the maintainer's native approval. A separately approved
write run uses its own `FW_AI_RC_PACKAGES_TOKEN`. An uncertain or partial
write stops for registry reconciliation.

## Stable release

`publish-stable` defaults to approval-gated verification of all four private
packages. `FW_STABLE_REQUEST` adds `channel: "stable"`, `selection: "all"`
and accepted `productSha` to the RC provenance fields. For private FW source,
the request names the exact `prepare-stable` archive and same-source
`stable-acceptance` run.

For public FW source, set `sourceVisibility: "public"`. Use the
`isolated-acceptance` run and the matching `prepare-stable` source proof.
Pass its artifact ID as `artifactId` and its ZIP digest as `sourceProofSha256`.
Pass `draftReleaseId`, `draftAssetId` and `archiveSha256` for the owner-uploaded
`fw-stable-evidence.zip` on an unpublished GitHub Release targeting the same
FW commit. The provenance credential must be able to read that draft and asset.

When GitHub denies a read-only credential access to the draft, use the
`package-release` environment for a sealed handoff up to 405,000 bytes.
Set `evidenceTransport: "environment"` and omit both draft IDs. Split the ZIP
with `stableEvidenceSecrets` and set the resulting temporary secrets in order.
Approval still binds the request digest, including the ZIP SHA-256. The job
reassembles and validates the ZIP in memory against the same source proof and
acceptance records. Delete the temporary evidence secrets after the registry
receipts are confirmed, or retain them for the same approved-request recovery
if a registry write stops partway.

The evidence archive includes seven package acceptance categories and a
consumer record binding the product, DS and each tarball. It explicitly
defers only `realPlatformAcceptance`.
vxtpl performs that acceptance after installing the stable packages and deploying to Prod.

A separately approved write uses `FW_STABLE_PACKAGES_TOKEN` only in the write
step. Every destination must retain the original private Framework RC and
agree on the previous stable version. Each core precedes its server. The
workflow checks immutable bytes, privacy, both tags and the other versions.
It retries registry receipt reads while a write becomes visible, including
when the write command gives an uncertain result.
A fresh approved dispatch for the same sealed request can resume a partial
release. The already published packages must form the first part of the
ordered cohort, be tagged latest and match the approved tarballs exactly.
Only missing versions are published.
