/**
 * Regression guard for task-272.
 *
 * `publicUser` in routes/auth.ts is `async` because it calls
 * `getUserTier`, which talks to RevenueCat. If any caller forgets to
 * `await` the result, Express serializes the unresolved Promise to
 * `{}` — and every signin / signup / me response hands the client an
 * empty user object with no email and no `tier`. The mobile client's
 * `isPremiumUser` then has nothing to check (no `tier === "premium"`,
 * no email to match against the unlimited allowlist), so the owner
 * account silently shows as Free on real builds.
 *
 * This test reads the auth.ts source and fails if a `publicUser(...)`
 * call appears without a preceding `await`. It's intentionally a
 * static check rather than an HTTP-level test because the bug is a
 * single missing keyword that doesn't otherwise change behaviour in
 * a way easy to mock against — but it is trivially expressible as a
 * source-level invariant.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const AUTH_SOURCE = readFileSync(join(HERE, "auth.ts"), "utf8");

describe("routes/auth.ts — publicUser callers", () => {
  it("every publicUser(...) call is awaited", () => {
    // Find every textual `publicUser(` call site and check the
    // immediately preceding tokens contain `await`. Skip the function
    // declaration itself (`async function publicUser`).
    const lines = AUTH_SOURCE.split("\n");
    const offenders: { line: number; text: string }[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.includes("publicUser(")) continue;
      // Skip the declaration line.
      if (/function\s+publicUser\s*\(/.test(line)) continue;
      // Allow `await publicUser(` on the same line.
      if (/\bawait\s+publicUser\s*\(/.test(line)) continue;
      // Allow other test/comment mentions that aren't actual calls.
      if (/^\s*\/\//.test(line) || /^\s*\*/.test(line)) continue;
      offenders.push({ line: i + 1, text: line.trim() });
    }
    expect(
      offenders,
      `publicUser(...) must always be awaited — task-272 regression. Offending lines:\n${offenders
        .map((o) => `  L${o.line}: ${o.text}`)
        .join("\n")}`,
    ).toEqual([]);
  });
});
