import { describe, expect, it } from "vitest";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";
import { BITBUCKET_SCOPES } from "./bitbucket";

describe("BITBUCKET_SCOPES", () => {
  it("are the ones the sign-in checks for", () => {
    const rust = readFileSync(new URL("../../src-tauri/src/bitbucket/account.rs", import.meta.url), "utf8");
    const list = /pub const SCOPES: \[&str; \d+\] = \[([^\]]*)\]/.exec(rust)?.[1] ?? "";
    expect([...list.matchAll(/"([^"]+)"/g)].map((found) => found[1])).toEqual(BITBUCKET_SCOPES);
  });
});
