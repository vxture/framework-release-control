import { runApprovedPublication } from "./publish-app-rc.mjs";

await runApprovedPublication("ai", process.env, process.argv.slice(2));
