import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild } from "esbuild";

const artifactDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(artifactDir, "../..");
const outFile = path.resolve(artifactDir, ".tmp-app.test.mjs");

async function main() {
  await esbuild({
    entryPoints: [path.resolve(artifactDir, "src/app.test.ts")],
    outfile: outFile,
    platform: "node",
    bundle: true,
    format: "esm",
    packages: "external",
    alias: {
      "@workspace/db": path.resolve(rootDir, "lib/db/src/index.ts"),
      "@workspace/api-zod": path.resolve(rootDir, "lib/api-zod/src/index.ts"),
    },
    logLevel: "silent",
  });

  try {
    const res = spawnSync(
      process.execPath,
      [
        "--test",
        "--experimental-strip-types",
        path.resolve(artifactDir, "src/lib/dates.test.ts"),
        path.resolve(artifactDir, "src/lib/finance.test.ts"),
        path.resolve(artifactDir, "src/lib/imports.test.ts"),
        outFile,
      ],
      { stdio: "inherit", env: { ...process.env, NODE_ENV: "test" } },
    );
    process.exitCode = res.status ?? 1;
  } finally {
    await rm(outFile, { force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
