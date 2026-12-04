#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { GO_MODULE_DIRS, goModuleVersion } from "./go-modules.mjs";

// The public npm packages of this monorepo, in the sequence of the
// dependencies. The @everr/otel-web and @everr/tanstack-start-otel packages
// use @everr/otel-errors. Thus the errors package must go to the registry first.
const PACKAGE_DIRS = [
  "packages/otel-errors",
  "packages/otel-web",
  "packages/tanstack-start-otel",
  "packages/otel-profiler",
];

const repoRoot = path.resolve(import.meta.dirname, "..");
const dryRun = process.argv.includes("--dry-run");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: process.env,
    stdio: "inherit",
  });

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function readManifest(packageDir) {
  const packageJsonPath = path.join(repoRoot, packageDir, "package.json");
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));

  if (!packageJson.name || !packageJson.version) {
    console.error(`Missing name or version in ${packageJsonPath}`);
    process.exit(1);
  }

  return { name: packageJson.name, version: packageJson.version };
}

function isPublished({ name, version }) {
  const result = spawnSync("npm", ["view", `${name}@${version}`, "version"], {
    cwd: repoRoot,
    env: process.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  if (result.status === 0 && result.stdout.trim() === version) {
    return true;
  }

  const output = `${result.stdout}\n${result.stderr}`;
  if (result.status !== 0 && output.includes("E404")) {
    return false;
  }

  console.error(output.trim());
  process.exit(result.status ?? 1);
}

for (const packageDir of PACKAGE_DIRS) {
  const manifest = readManifest(packageDir);
  console.log(`Preparing ${manifest.name}@${manifest.version}`);

  if (dryRun) {
    console.log("Dry run: skipping npm lookup, build, and publish.");
    continue;
  }

  if (isPublished(manifest)) {
    console.log(`${manifest.name}@${manifest.version} is already published.`);
    continue;
  }

  run("pnpm", ["--filter", manifest.name, "build"]);
  run("pnpm", ["--filter", manifest.name, "publish", "--access", "public", "--no-git-checks"]);
}

function tagExists(tag) {
  const result = spawnSync("git", ["rev-parse", "--quiet", "--verify", `refs/tags/${tag}`], {
    cwd: repoRoot,
    stdio: "ignore",
  });
  return result.status === 0;
}

// changesets/action pushes only the package@version tags that `changeset tag`
// prints, so the Go module tags are pushed here. The checkout's credentials
// are the release app token.
const goTags = GO_MODULE_DIRS.map((moduleDir) => `${moduleDir}/v${goModuleVersion(moduleDir)}`);

if (dryRun) {
  console.log("Dry run: skipping tagging.");
  for (const tag of goTags) console.log(`Would tag ${tag}`);
} else {
  run("pnpm", ["run", "changeset:tag"]);
  for (const tag of goTags) {
    if (tagExists(tag)) {
      console.log(`${tag} already exists.`);
      continue;
    }
    run("git", ["tag", tag]);
    run("git", ["push", "origin", `refs/tags/${tag}`]);
  }
}
