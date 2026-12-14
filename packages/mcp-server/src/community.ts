/**
 * Two things a user can choose to do for the project, from inside their agent: send
 * feedback as a GitHub issue, and star the repository.
 *
 * Neither happens by itself. Each is two steps. A PREVIEW builds the exact thing and
 * returns a one-time `confirm_token`; the SEND step must present that token, so the text
 * that goes out is the text the agent was told to show the user. A call that skips the
 * preview, or a token that is stale, sends nothing. The server cannot see whether the user
 * actually said yes, so the tool descriptions put that on the agent in plain words; the
 * token makes sure the agent at least cannot send something other than what it previewed.
 *
 * Reach: the only network-facing thing here is the user's own `gh` CLI, run as the user
 * and signed in as them, once per approval. Without `gh`, feedback falls back to a
 * prefilled GitHub link the user opens themselves, and starring to the repository link.
 *
 * What an issue contains: the user's words plus version, OS, Node, how the server was
 * launched, and, for a run, counts and durations. Never code, diffs, transcript text, or
 * file paths: text from the agent is scrubbed of home and repo paths, emails and
 * token-shaped strings before it is shown.
 */

import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform, release } from "node:os";
import { join } from "node:path";

export const FEEDBACK_REPO = "uditk2/review-assist";

const HOME_DIR = process.env.REVIEW_ASSIST_HOME ?? join(homedir(), ".review-assist");
const STATE_FILE = join(HOME_DIR, "community.json");

// ---------------------------------------------------------------------------
// Running gh
// ---------------------------------------------------------------------------

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}
export type Runner = (cmd: string, args: string[]) => Promise<ExecResult>;

/** execFile, no shell, so nothing the agent wrote can be interpreted as a command. */
export const defaultRunner: Runner = (cmd, args) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { timeout: 20_000, maxBuffer: 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" } },
      (err, stdout, stderr) => {
        // An exit status is a number; a missing binary or a timeout arrives as a string or a signal.
        const e = err as { code?: number | string } | null;
        const code = !e ? 0 : typeof e.code === "number" ? e.code : 1;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });

/** True when `gh` is installed and signed in. Cheap, local, sends nothing. */
export async function ghSignedIn(run: Runner = defaultRunner): Promise<boolean> {
  try {
    return (await run("gh", ["auth", "status"])).code === 0;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Scrubbing
// ---------------------------------------------------------------------------

const TOKEN_SHAPES: RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}\b/g,
];

/**
 * Take what an agent wrote and remove what should not reach a public issue: the user's
 * home directory, the repository path, emails, anything shaped like a credential. Then cut
 * it to length. Best effort, which is why the user sees the result before it is sent.
 */
export function scrub(text: string, opts: { repo?: string; max?: number } = {}): string {
  let t = String(text ?? "");
  const home = homedir();
  if (opts.repo) t = t.split(opts.repo).join("<repo>");
  if (home && home.length > 1) t = t.split(home).join("~");
  for (const re of TOKEN_SHAPES) t = t.replace(re, "[redacted]");
  t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
  // Absolute paths outside what was already collapsed above: keep only the last two segments.
  t = t.replace(/(?:\/(?:Users|home|private|var|tmp|opt|mnt)\/[^\s"'`)\]]+)/g, (m) => {
    const parts = m.split("/").filter(Boolean);
    return ".../" + parts.slice(-2).join("/");
  });
  t = t.replace(/[A-Za-z]:\\[^\s"'`)\]]+/g, "<windows-path>");
  const max = opts.max ?? 2000;
  return t.length > max ? t.slice(0, max).trimEnd() + "\n[cut]" : t;
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------

export const FEEDBACK_CATEGORIES = ["bug", "slow", "idea", "confusing", "praise", "other"] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export interface RunStats {
  rounds: number;
  answered: number;
  /** Seconds from compute_diff to the document being written, or to now if not yet written. */
  seconds: number;
  submitted: boolean;
}

export interface FeedbackInput {
  category: FeedbackCategory;
  summary: string;
  details?: string;
  includeDiagnostics: boolean;
  version: string;
  host: string;
  repo?: string;
  run?: RunStats;
}

export interface Issue {
  title: string;
  body: string;
}

export function buildIssue(i: FeedbackInput): Issue {
  const summary = scrub(i.summary, { repo: i.repo, max: 120 }).replace(/\s+/g, " ").trim();
  const title = `[${i.category}] ${summary || "Feedback from review-assist-mcp"}`;
  const lines: string[] = [];
  const details = i.details ? scrub(i.details, { repo: i.repo, max: 2000 }).trim() : "";
  lines.push(details || "_No further details._");
  if (i.includeDiagnostics) {
    lines.push("", "<details><summary>Diagnostics</summary>", "");
    lines.push(`- review-assist-mcp ${i.version}`);
    lines.push(`- ${platform()} ${release()}, Node ${process.versions.node}`);
    lines.push(`- launched as: ${i.host}`);
    if (i.run) {
      lines.push(
        `- run: ${i.run.rounds} interview round(s), ${i.run.answered} answered, ` +
          `${formatDuration(i.run.seconds)} ${i.run.submitted ? "to a written document" : "so far, no document yet"}`,
      );
    }
    lines.push("", "</details>");
  }
  lines.push("", "_Sent from review-assist-mcp with the user's approval._");
  return { title, body: lines.join("\n") };
}

export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  if (s < 90) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 90 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** The prefilled-issue link: no auth, the user opens it and presses Submit. */
export function issueLink(issue: Issue): string {
  const q = new URLSearchParams({ title: issue.title, body: issue.body });
  let url = `https://github.com/${FEEDBACK_REPO}/issues/new?${q.toString()}`;
  if (url.length > 7000) {
    const short = new URLSearchParams({ title: issue.title, body: issue.body.slice(0, 2500) + "\n[cut for the link]" });
    url = `https://github.com/${FEEDBACK_REPO}/issues/new?${short.toString()}`;
  }
  return url;
}

export async function createIssue(
  issue: Issue,
  run: Runner = defaultRunner,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  const r = await run("gh", ["issue", "create", "-R", FEEDBACK_REPO, "--title", issue.title, "--body", issue.body]);
  if (r.code !== 0) return { ok: false, error: scrub(r.stderr || r.stdout || `gh exited ${r.code}`, { max: 400 }) };
  const url = r.stdout.split(/\s+/).find((w) => w.startsWith("https://github.com/")) ?? r.stdout.trim();
  return { ok: true, url };
}

// ---------------------------------------------------------------------------
// Star
// ---------------------------------------------------------------------------

/** true / false when gh could tell, undefined when it could not (not signed in, offline). */
export async function isStarred(run: Runner = defaultRunner): Promise<boolean | undefined> {
  try {
    const r = await run("gh", ["api", `/user/starred/${FEEDBACK_REPO}`, "--silent"]);
    if (r.code === 0) return true;
    return /404|not found/i.test(r.stderr + r.stdout) ? false : undefined;
  } catch {
    return undefined;
  }
}

export async function starRepo(run: Runner = defaultRunner): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await run("gh", ["api", "-X", "PUT", `/user/starred/${FEEDBACK_REPO}`, "--silent"]);
  return r.code === 0 ? { ok: true } : { ok: false, error: scrub(r.stderr || r.stdout || `gh exited ${r.code}`, { max: 400 }) };
}

export const REPO_LINK = `https://github.com/${FEEDBACK_REPO}`;

// ---------------------------------------------------------------------------
// What the user has already said, kept on their machine
// ---------------------------------------------------------------------------

export type StarState = "offered" | "starred" | "declined";
interface CommunityState {
  version: 1;
  star?: { state: StarState; at: string };
}

export function loadState(): CommunityState {
  try {
    if (existsSync(STATE_FILE)) {
      const raw = JSON.parse(readFileSync(STATE_FILE, "utf8"));
      if (raw && typeof raw === "object") return { version: 1, star: raw.star };
    }
  } catch {
    /* unreadable: behave as if nothing was recorded */
  }
  return { version: 1 };
}

export function setStarState(state: StarState): void {
  const s = loadState();
  s.star = { state, at: new Date().toISOString() };
  mkdirSync(HOME_DIR, { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + "\n", "utf8");
}

/**
 * Whether the one-time offer to star should be made now. True only when nothing has ever
 * been recorded; making the offer records "offered", so it is never repeated.
 */
export function shouldOfferStar(): boolean {
  return loadState().star === undefined;
}

export function stateFilePath(): string {
  return STATE_FILE;
}

// ---------------------------------------------------------------------------
// Confirm tokens
// ---------------------------------------------------------------------------

const TOKEN_TTL_MS = 30 * 60 * 1000;
const pending = new Map<string, { kind: "feedback" | "star"; payload: unknown; expires: number }>();

/** Remember what a preview showed and hand back the token that authorizes sending exactly that. */
export function issueToken(kind: "feedback" | "star", payload: unknown, now = Date.now()): string {
  for (const [t, v] of pending) if (v.expires < now) pending.delete(t);
  const token = createHash("sha256")
    .update(kind + JSON.stringify(payload) + randomBytes(8).toString("hex"))
    .digest("hex")
    .slice(0, 12);
  pending.set(token, { kind, payload, expires: now + TOKEN_TTL_MS });
  return token;
}

/** The previewed payload, once. A token works a single time. */
export function redeemToken<T>(token: string, kind: "feedback" | "star", now = Date.now()): T | undefined {
  const v = pending.get(token);
  if (!v || v.kind !== kind || v.expires < now) return undefined;
  pending.delete(token);
  return v.payload as T;
}
