import * as fs from "node:fs";
import * as path from "node:path";

export const repoRoot = path.resolve(import.meta.dirname, "..");

// Go modules versioned by changesets through a private package.json next to
// their go.mod. The Go module proxy only resolves tags named
// <module dir>/v<version>, so the changesets tag (@everr/go-profiler@x.y.z)
// is not enough on its own.
export const GO_MODULE_DIRS = ["sdk/go/profiler"];

export function goModuleVersion(moduleDir) {
  const packageJsonPath = path.join(repoRoot, moduleDir, "package.json");
  const { version } = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  if (!version) {
    console.error(`Missing version in ${packageJsonPath}`);
    process.exit(1);
  }
  return version;
}
