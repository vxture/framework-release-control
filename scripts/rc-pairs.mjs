import assert from "node:assert/strict";

const pairs = {
  app: ["packages/framework", "packages/framework-server"],
  ai: ["packages/ai-framework", "packages/ai-framework-server"],
};

export const stableCategories = Object.freeze([
  "frameworkImplementation", "packedConsumers", "productIsolation", "browserServerBoundary",
  "figmaParity", "vxtplAcceptance", "userVisualAcceptance",
]);

export const stableDeferredAcceptance = Object.freeze(["realPlatformAcceptance"]);

export function releaseScope(selection) {
  if (selection !== "all") return rcPair(selection);
  const app = rcPair("app"), ai = rcPair("ai");
  return { selection, names: [...app.names, ...ai.names], directories: [...app.directories, ...ai.directories],
    prepareJob: "prepare-stable", publishJob: "publish-stable", label: "Framework stable" };
}

export function rcPair(selection) {
  assert.ok(Object.hasOwn(pairs, selection), "Unknown Framework RC pair");
  return {
    selection,
    directories: pairs[selection],
    names: ["", "-server"].map(suffix => "@vxturestudio/" + selection + "-framework" + suffix),
    prepareJob: "prepare-" + selection + "-rc",
    publishJob: "publish-" + selection + "-rc",
    label: selection === "ai" ? "AI" : "App",
  };
}
