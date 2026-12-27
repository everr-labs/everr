#!/usr/bin/env node
// Runs after `changeset version`. Pins the Blood package and its install
// commands to the version that the release workflow publishes to everr-blood.
import * as fs from "node:fs";
import * as path from "node:path";

const repoRoot = path.resolve(import.meta.dirname, "..");
const { version } = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "sdk/blood/everr/package.json"), "utf8"),
);

const install = [
  /github:everr-labs\/everr-blood@v\S+/g,
  `github:everr-labs/everr-blood@v${version}`,
];
const targets = [
  ["sdk/blood/everr/package.blood", /^ {4}version: "[^"]+"$/gm, `    version: "${version}"`],
  [
    "sdk/blood/everr/recorder.blood",
    /"telemetry\.sdk\.version", "[^"]+"/g,
    `"telemetry.sdk.version", "${version}"`,
  ],
  ["sdk/blood/everr/README.md", ...install],
  ["packages/docs/content/docs/integrations/blood.mdx", ...install],
  ["skills/everr-setup-telemetry/rules/blood.md", ...install],
];

const updates = targets.map(([file, pattern, replacement]) => {
  const filePath = path.join(repoRoot, file);
  const content = fs.readFileSync(filePath, "utf8");
  const matches = content.match(pattern) ?? [];
  if (matches.length !== 1) {
    console.error(`Expected 1 version to pin in ${filePath}, found ${matches.length}.`);
    process.exit(1);
  }
  return [filePath, content.replace(pattern, replacement)];
});

for (const [filePath, content] of updates) {
  fs.writeFileSync(filePath, content);
}
console.log(`Pinned the Blood package to ${version}`);
