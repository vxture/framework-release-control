import assert from "node:assert/strict";

const pairs = {
  app: ["packages/framework", "packages/framework-server"],
  ai: ["packages/ai-framework", "packages/ai-framework-server"],
};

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
