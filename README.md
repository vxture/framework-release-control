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
Release approval and artifact verification for Vxture Framework
