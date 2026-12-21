import { describe, expect, it } from "vitest";

import packageJson from "../package.json";
import { checkNode, parseMinimum } from "./check-node.mjs";

describe("checkNode", () => {
  it("refuses an older major or minor, naming both versions and nvm use", () => {
    for (const running of ["20.19.0", "24.14.9"]) {
      const message = checkNode(running, ">=24.15");
      expect(message).toContain(`Node ${running}`);
      expect(message).toContain(">=24.15");
      expect(message).toContain("nvm use");
    }
  });

  it("accepts the minimum itself", () => {
    expect(checkNode("24.15.0", ">=24.15")).toBeNull();
  });

  it("accepts newer versions", () => {
    expect(checkNode("24.16.0", ">=24.15")).toBeNull();
    expect(checkNode("25.0.0", ">=24.15")).toBeNull();
  });

  it("reads a version with a prerelease suffix", () => {
    expect(checkNode("v24.15.0-pre", ">=24.15")).toBeNull();
    expect(checkNode("v24.14.0-pre", ">=24.15")).not.toBeNull();
  });

  it("compares the patch when the range gives one", () => {
    expect(checkNode("24.15.1", ">=24.15.2")).not.toBeNull();
    expect(checkNode("24.15.2", ">=24.15.2")).toBeNull();
  });

  it("reads its minimum from package.json engines", () => {
    expect(parseMinimum(packageJson.engines.node)).toEqual([24, 15, 0]);
  });

  it("rejects a range it cannot read rather than guessing", () => {
    expect(() => parseMinimum("^24")).toThrow(/engines.node/);
  });
});
