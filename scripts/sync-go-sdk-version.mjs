#!/usr/bin/env node
// Runs after `changeset version`. Writes each Go module's package.json version
// into its version.go, which the module reports as its instrumentation scope
// version.
import * as fs from "node:fs";
import * as path from "node:path";
import { GO_MODULE_DIRS, goModuleVersion, repoRoot } from "./go-modules.mjs";

const pattern = /const version = "[^"]*"/;

for (const moduleDir of GO_MODULE_DIRS) {
  const version = goModuleVersion(moduleDir);
  const versionPath = path.join(repoRoot, moduleDir, "version.go");
  const source = fs.readFileSync(versionPath, "utf8");
  if (!pattern.test(source)) {
    console.error(`No version constant in ${versionPath}`);
    process.exit(1);
  }
  fs.writeFileSync(versionPath, source.replace(pattern, `const version = "${version}"`));
  console.log(`Set ${moduleDir} version to ${version}`);
}
