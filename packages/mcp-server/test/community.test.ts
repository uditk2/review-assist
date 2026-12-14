/**
 * The feedback and star tools are the only things in this server that reach GitHub, so what
 * they send, and that they send nothing the user was not shown, is tested directly.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ra-community-"));
  process.env.REVIEW_ASSIST_HOME = dir;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  delete process.env.REVIEW_ASSIST_HOME;
});

// The state file path is read at import time, so import after the env is set.
const load = async () => {
  const { vi } = await import("vitest");
  vi.resetModules();
  return import("../src/community.js");
};

describe("scrub", () => {
  it("removes the home directory, the repo path, emails and credentials", async () => {
    const { scrub } = await load();
    const t = scrub(
      `failed in ${homedir()}/work/app, repo /srv/secret-repo, mail a.b@example.com, ` +
        `token ghp_abcdefghijklmnopqrstuvwxyz0123456789 and sk-abcdefghijklmnopqrstuv`,
      { repo: "/srv/secret-repo" },
    );
    expect(t).not.toContain(homedir() + "/work");
    expect(t).not.toContain("/srv/secret-repo");
    expect(t).not.toContain("a.b@example.com");
    expect(t).not.toContain("ghp_");
    expect(t).not.toContain("sk-abcdef");
    expect(t).toContain("<repo>");
  });

  it("collapses an absolute path to its last two segments and cuts to length", async () => {
    const { scrub } = await load();
    expect(scrub("see /Users/someone/code/app/src/index.ts now")).toBe("see .../src/index.ts now");
    expect(scrub("x".repeat(50), { max: 10 })).toBe("xxxxxxxxxx\n[cut]");
  });
});

describe("buildIssue", () => {
  const base = {
    category: "slow" as const,
    summary: "Distillation took long",
    includeDiagnostics: true,
    version: "1.2.0",
    host: "MCP server",
  };

  it("puts the category in the title and the diagnostics in a collapsed block", async () => {
    const { buildIssue } = await load();
    const i = buildIssue({ ...base, details: "Round 2 stalled.", run: { rounds: 3, answered: 2, seconds: 400, submitted: true } });
    expect(i.title).toBe("[slow] Distillation took long");
    expect(i.body).toContain("Round 2 stalled.");
    expect(i.body).toContain("review-assist-mcp 1.2.0");
    expect(i.body).toContain("3 interview round(s), 2 answered, 6m 40s to a written document");
  });

  it("leaves the diagnostics out when asked", async () => {
    const { buildIssue } = await load();
    const i = buildIssue({ ...base, includeDiagnostics: false, run: { rounds: 1, answered: 1, seconds: 5, submitted: false } });
    expect(i.body).not.toContain("Diagnostics");
    expect(i.body).not.toContain("1.2.0");
  });

  it("scrubs what the agent wrote", async () => {
    const { buildIssue } = await load();
    const i = buildIssue({ ...base, summary: `crash at ${homedir()}/p`, details: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789" });
    expect(i.title).not.toContain(homedir());
    expect(i.body).not.toContain("ghp_");
  });

  it("gives a prefilled link that carries the title", async () => {
    const { buildIssue, issueLink } = await load();
    const link = issueLink(buildIssue({ ...base }));
    expect(link.startsWith("https://github.com/uditk2/review-assist/issues/new?")).toBe(true);
    expect(decodeURIComponent(link)).toContain("[slow]");
  });
});

describe("confirm tokens", () => {
  it("work once, for the kind they were issued for, and expire", async () => {
    const { issueToken, redeemToken } = await load();
    const t = issueToken("feedback", { a: 1 }, 1000);
    expect(redeemToken(t, "star", 1000)).toBeUndefined();
    expect(redeemToken(t, "feedback", 1000)).toEqual({ a: 1 });
    expect(redeemToken(t, "feedback", 1000)).toBeUndefined();
    const late = issueToken("feedback", {}, 1000);
    expect(redeemToken(late, "feedback", 1000 + 31 * 60 * 1000)).toBeUndefined();
    expect(redeemToken("nope", "feedback")).toBeUndefined();
  });
});

describe("gh", () => {
  const runner = (code: number, stdout = "", stderr = "") => async () => ({ code, stdout, stderr });

  it("files the issue against this repo with arguments, not a shell string", async () => {
    const { createIssue, FEEDBACK_REPO } = await load();
    const calls: string[][] = [];
    const r = await createIssue({ title: "t; rm -rf /", body: "b" }, async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: "https://github.com/uditk2/review-assist/issues/99\n", stderr: "" };
    });
    expect(r).toEqual({ ok: true, url: "https://github.com/uditk2/review-assist/issues/99" });
    expect(calls[0]).toEqual(["gh", "issue", "create", "-R", FEEDBACK_REPO, "--title", "t; rm -rf /", "--body", "b"]);
  });

  it("reports a failed create without throwing", async () => {
    const { createIssue } = await load();
    const r = await createIssue({ title: "t", body: "b" }, runner(1, "", "HTTP 403"));
    expect(r).toEqual({ ok: false, error: "HTTP 403" });
  });

  it("tells starred, not starred and unknown apart", async () => {
    const { isStarred } = await load();
    expect(await isStarred(runner(0))).toBe(true);
    expect(await isStarred(runner(1, "", "gh: Not Found (HTTP 404)"))).toBe(false);
    expect(await isStarred(runner(1, "", "network down"))).toBeUndefined();
  });

  it("stars with a PUT and treats gh missing as not signed in", async () => {
    const { starRepo, ghSignedIn } = await load();
    const calls: string[][] = [];
    expect(await starRepo(async (c, a) => (calls.push([c, ...a]), { code: 0, stdout: "", stderr: "" }))).toEqual({ ok: true });
    expect(calls[0].slice(0, 4)).toEqual(["gh", "api", "-X", "PUT"]);
    expect(await ghSignedIn(async () => { throw new Error("ENOENT"); })).toBe(false);
  });
});

describe("the one-time offer", () => {
  it("is made once, and never after a decline or a star", async () => {
    const { shouldOfferStar, setStarState, loadState } = await load();
    expect(shouldOfferStar()).toBe(true);
    setStarState("offered");
    expect(shouldOfferStar()).toBe(false);
    setStarState("declined");
    expect(loadState().star?.state).toBe("declined");
    expect(shouldOfferStar()).toBe(false);
  });
});
