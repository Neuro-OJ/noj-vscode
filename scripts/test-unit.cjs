const { spawnSync } = require("node:child_process");
const { readdirSync } = require("node:fs");
const { join } = require("node:path");

function findTests(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return findTests(path);
    }
    return entry.isFile() && entry.name.endsWith(".test.js") ? [path] : [];
  });
}

const files = findTests(join("out", "test")).sort();
if (files.length === 0) {
  throw new Error("No compiled unit tests found in out/test");
}

const result = spawnSync(process.execPath, ["--test", ...files], {
  stdio: "inherit",
});
if (result.error) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
