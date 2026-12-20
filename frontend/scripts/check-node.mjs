// Stops `npm run dev|build|start` on a Node older than package.json's engines.node (#135).
// Plain JavaScript with no dependencies, so it runs on the old Node it has to refuse.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** [major, minor, patch] from a ">=X[.Y[.Z]]" range, the only form engines.node uses. */
export function parseMinimum(range) {
  const match = /^>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range.trim());
  if (!match) throw new Error(`Can't read engines.node "${range}": expected ">=X.Y".`);
  return match.slice(1).map((part) => Number(part ?? 0));
}

/** An error message when `running` is below `range`, otherwise null. */
export function checkNode(running, range) {
  const minimum = parseMinimum(range);
  const actual = running
    .replace(/^v/, "")
    .split(".")
    .map((part) => parseInt(part, 10));
  for (let i = 0; i < 3; i++) {
    if ((actual[i] ?? 0) > minimum[i]) return null;
    if ((actual[i] ?? 0) < minimum[i]) {
      return (
        `Superday's frontend needs Node ${range}, but this is Node ${running}.\n` +
        "Switch with `nvm use` in frontend/ (it reads .nvmrc), then run the command again."
      );
    }
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  const message = checkNode(process.versions.node, packageJson.engines.node);
  if (message) {
    console.error(message);
    process.exit(1);
  }
}
