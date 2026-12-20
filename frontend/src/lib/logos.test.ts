// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

// Every file in public/logos is shown somewhere, and every logo the code names exists.
const root = process.cwd();
const logos = readdirSync(join(root, "public/logos")).sort();

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}
const code = sources(join(root, "src")).map((path) => ({
  path: relative(root, path),
  text: readFileSync(path, "utf8"),
}));

describe("public/logos", () => {
  it("has no file the app doesn't use", () => {
    const unused = logos.filter(
      (file) => !code.some(({ text }) => text.includes(`"${file}"`) || text.includes(`/logos/${file}`)),
    );
    expect(unused).toEqual([]);
  });

  it("has every logo the code names", () => {
    const named = code.flatMap(({ text }) => [...text.matchAll(/["/]([\w-]+\.(?:png|svg))"/g)].map((m) => m[1]));
    expect(named.length).toBeGreaterThan(0);
    expect(named.filter((file) => !logos.includes(file))).toEqual([]);
  });
});
