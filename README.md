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
is available for wiring into an approved release workflow.

The registry canary workflow uses a separate approval environment. After
approval, its short-lived package credential creates a private synthetic
package and verifies the package visibility and registry integrity. A separate
job with the control repository's workflow token checks that it cannot add
a version. The canary has no Framework code or dependencies.
Release approval and artifact verification for Vxture Framework
