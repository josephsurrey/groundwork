import { describe, expect, it, vi } from "vitest";
import {
  buildDigestBody,
  buildDigestSubject,
  computeDigestCounts,
  isOverdue,
  runDailyDigest,
  type DailyDigestDeps,
  type DigestCandidate,
  type DigestTaskRead,
} from "./daily-digest";
import type { EmailSender } from "./email-sender";

// F-077 digest-core tests (AC 1 + AC 2 + deliverable 3's dispatch): the two
// counts §7.10(c) names against fixtures, the plain-text body (counts and
// titles only — the §7.7 no-resident-names assertion), and the per-recipient
// dispatch with recorded sent/skipped outcomes. All runs use a MOCKED clock;
// the sender is a scripted double — no email ever leaves the suite.

const TODAY = "2026-12-12";

/** A task read; description is the title the body may render. */
function task(overrides: Partial<DigestTaskRead> = {}): DigestTaskRead {
  return {
    description: "Sweep the trimmings",
    status: "new",
    ...overrides,
  };
}

function candidate(overrides: Partial<DigestCandidate> = {}): DigestCandidate {
  return {
    email: "pm@groundwork.test",
    role: "property-manager",
    digestEnabled: true,
    ...overrides,
  };
}

/** Scripted sender double: per-call outcomes, plus everything it was handed. */
function makeSender(outcomes: Array<"ok" | "fail" | "throw"> = []) {
  const seen: Array<{ to: string; subject: string; text: string }> = [];
  let index = 0;
  const sender: EmailSender = {
    async send(message) {
      seen.push({ ...message });
      const outcome = outcomes[index];
      index += 1;
      if (outcome === "throw") throw new Error("provider socket exploded");
      return outcome === "fail"
        ? { ok: false, statusCode: 500, message: "Email provider returned HTTP 500" }
        : { ok: true };
    },
  };
  return { sender, seen };
}

function makeDeps(
  overrides: Partial<DailyDigestDeps> & { now(): string; sender: EmailSender },
): DailyDigestDeps {
  return {
    listDigestCandidates: async () => [candidate()],
    listTasks: async () => [],
    emailConfigured: () => true,
    ...overrides,
  };
}

describe("digest counts (F-077 AC 1 — the two numbers §7.10(c) names)", () => {
  it("open-only: new tasks with no due date count open, never overdue", () => {
    const tasks = [
      task({ description: "T1" }),
      task({ description: "T2", status: "assigned" }),
      task({ description: "T3" }),
    ];
    expect(computeDigestCounts(tasks, TODAY)).toEqual({ open: 3, overdue: 0 });
  });

  it("overdue-only: every not-done task with a past due date is open AND overdue", () => {
    const tasks = [
      task({ description: "T1", scheduledFor: "2026-12-01" }),
      task({ description: "T2", status: "assigned", scheduledFor: "2026-12-11" }),
    ];
    expect(computeDigestCounts(tasks, TODAY)).toEqual({ open: 2, overdue: 2 });
  });

  it("mixed: open and overdue split honestly", () => {
    const tasks = [
      task({ description: "T1", scheduledFor: "2026-12-01" }),
      task({ description: "T2" }),
      task({ description: "T3", scheduledFor: "2026-12-25" }),
    ];
    expect(computeDigestCounts(tasks, TODAY)).toEqual({ open: 3, overdue: 1 });
  });

  it("done-but-overdue is EXCLUDED from both counts", () => {
    const tasks = [
      task({ description: "finished late", status: "done", scheduledFor: "2026-12-01" }),
      task({ description: "still open", scheduledFor: "2026-12-01" }),
    ];
    expect(computeDigestCounts(tasks, TODAY)).toEqual({ open: 1, overdue: 1 });
  });

  it("boundary due dates: due TODAY is open not overdue; YESTERDAY is overdue", () => {
    expect(
      computeDigestCounts([task({ scheduledFor: TODAY })], TODAY),
    ).toEqual({ open: 1, overdue: 0 });
    expect(
      computeDigestCounts([task({ scheduledFor: "2026-12-11" })], TODAY),
    ).toEqual({ open: 1, overdue: 1 });
  });

  it("absent or malformed due dates can never be overdue", () => {
    expect(
      computeDigestCounts([task(), task({ scheduledFor: "" }), task({ scheduledFor: "12/07/2026" })], TODAY),
    ).toEqual({ open: 3, overdue: 0 });
  });

  it("isOverdue mirrors the counts' rule (due date past, not done)", () => {
    expect(isOverdue(task({ scheduledFor: "2026-12-01" }), TODAY)).toBe(true);
    expect(isOverdue(task({ scheduledFor: TODAY }), TODAY)).toBe(false);
    expect(isOverdue(task({ status: "done", scheduledFor: "2026-12-01" }), TODAY)).toBe(false);
    expect(isOverdue(task(), TODAY)).toBe(false);
    expect(isOverdue(task({ scheduledFor: "2026-13-40" }), TODAY)).toBe(false);
  });

  it("an empty read is zero/zero", () => {
    expect(computeDigestCounts([], TODAY)).toEqual({ open: 0, overdue: 0 });
  });
});

describe("digest body (F-077 AC 2 — counts as text, §7.7 no resident names)", () => {
  it("contains the two counts as text", () => {
    const tasks = [
      task({ description: "T1", scheduledFor: "2026-12-01" }),
      task({ description: "T2" }),
    ];
    const body = buildDigestBody({ open: 2, overdue: 1 }, tasks, TODAY);
    expect(body).toContain("Open tasks: 2");
    expect(body).toContain("Overdue tasks: 1");
  });

  it("never renders a resident name even when the read carries one (§7.7)", () => {
    const tasks = [
      task({
        description: "Prune the roses",
        scheduledFor: "2026-12-01",
        residentName: "Doris Higgins",
      }),
      task({ description: "Mulch Villa 3 border", residentName: "Alan Petersen" }),
    ];
    const body = buildDigestBody({ open: 2, overdue: 1 }, tasks, TODAY);
    expect(body).not.toContain("Doris");
    expect(body).not.toContain("Higgins");
    expect(body).not.toContain("Alan");
    expect(body).not.toContain("Petersen");
    expect(body).toContain("Prune the roses (due 2026-12-01)");
    // Open-not-overdue titles are not itemized — the body carries the two
    // counts (§7.10(c)) and the overdue work list, nothing more.
  });

  it("zero overdue renders the none line, not an empty section", () => {
    const body = buildDigestBody({ open: 2, overdue: 0 }, [task(), task()], TODAY);
    expect(body).toContain("Overdue work: none.");
  });

  it("the subject carries the app name and the date only", () => {
    expect(buildDigestSubject(TODAY)).toBe("Groundwork daily digest 2026-12-12");
  });
});

describe("runDailyDigest (F-077 AC 3 core — mocked clock, recorded outcomes)", () => {
  it("an enabled PM is sent the digest; the send carries subject and the body counts", async () => {
    const { sender, seen } = makeSender(["ok"]);
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        listTasks: async () => [
          task({ description: "Overdue work", scheduledFor: "2026-12-10" }),
          task({ description: "Open work" }),
        ],
        sender,
      }),
    );
    expect(report).toEqual({
      date: TODAY,
      openCount: 2,
      overdueCount: 1,
      entries: [{ recipient: "pm@groundwork.test", outcome: "sent" }],
      errors: [],
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].to).toBe("pm@groundwork.test");
    expect(seen[0].subject).toBe(`Groundwork daily digest ${TODAY}`);
    expect(seen[0].text).toContain("Open tasks: 2");
    expect(seen[0].text).toContain("Overdue tasks: 1");
  });

  it("staff are skipped with not-property-manager even when their toggle is on (§7.10(c))", async () => {
    const { sender, seen } = makeSender();
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        listDigestCandidates: async () => [
          candidate({ email: "lawn@groundwork.test", role: "lawn-team", digestEnabled: true }),
        ],
        sender,
      }),
    );
    expect(report.entries).toEqual([
      {
        recipient: "lawn@groundwork.test",
        outcome: "skipped",
        reason: "not-property-manager",
      },
    ]);
    expect(seen).toHaveLength(0);
    expect(report.errors).toEqual([]);
  });

  it("a PM with the digest off is skipped with digest-off (the §3 default is off)", async () => {
    const { sender, seen } = makeSender();
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        listDigestCandidates: async () => [
          candidate({ digestEnabled: false }),
        ],
        sender,
      }),
    );
    expect(report.entries).toEqual([
      {
        recipient: "pm@groundwork.test",
        outcome: "skipped",
        reason: "digest-off",
      },
    ]);
    expect(seen).toHaveLength(0);
  });

  it("a PM with no usable email is skipped with no-email", async () => {
    const { sender } = makeSender();
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        listDigestCandidates: async () => [candidate({ email: "  " })],
        sender,
      }),
    );
    expect(report.entries).toEqual([
      { recipient: "  ", outcome: "skipped", reason: "no-email" },
    ]);
  });

  it("no provider configured: EVERY candidate records skipped no-provider, the sender is never called, nothing throws (deliverable 4)", async () => {
    const { sender, seen } = makeSender();
    const log = vi.fn();
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        listDigestCandidates: async () => [
          candidate(),
          candidate({ email: "lawn@groundwork.test", role: "lawn-team" }),
        ],
        emailConfigured: () => false,
        sender,
        log,
      }),
    );
    // The counts stay honest even when every send is skipped.
    expect(report.date).toBe(TODAY);
    expect(report.openCount).toBe(0);
    expect(report.overdueCount).toBe(0);
    expect(report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "skipped", reason: "no-provider" },
      { recipient: "lawn@groundwork.test", outcome: "skipped", reason: "no-provider" },
    ]);
    expect(report.errors).toEqual([]);
    expect(seen).toHaveLength(0);
    expect(log).not.toHaveBeenCalled();
  });

  it("a failed send outcome is recorded as skipped send-failed plus the logged error", async () => {
    const { sender } = makeSender(["fail"]);
    const log = vi.fn();
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        sender,
        log,
      }),
    );
    expect(report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "skipped", reason: "send-failed" },
    ]);
    expect(report.errors).toEqual(["Email provider returned HTTP 500"]);
    expect(log).toHaveBeenCalledWith("Email provider returned HTTP 500");
  });

  it("a THROWING sender is caught like a failure: skipped send-failed, the run continues, nothing throws", async () => {
    const { sender } = makeSender(["throw", "ok"]);
    const log = vi.fn();
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        listDigestCandidates: async () => [
          candidate({ email: "pm@groundwork.test" }),
          candidate({ email: "pm2@groundwork.test" }),
        ],
        sender,
        log,
      }),
    );
    expect(report.entries).toEqual([
      { recipient: "pm@groundwork.test", outcome: "skipped", reason: "send-failed" },
      { recipient: "pm2@groundwork.test", outcome: "sent" },
    ]);
    expect(report.errors).toEqual(["provider socket exploded"]);
  });

  it("a throwing task read never throws: errors recorded, the report still returns", async () => {
    const { sender, seen } = makeSender();
    const log = vi.fn();
    const report = await runDailyDigest(
      makeDeps({
        now: () => `${TODAY}T09:00:00.000Z`,
        listTasks: async () => {
          throw new Error("tasks table unavailable");
        },
        sender,
        log,
      }),
    );
    expect(report.openCount).toBe(0);
    expect(report.overdueCount).toBe(0);
    expect(report.entries).toEqual([]);
    expect(report.errors).toEqual(["tasks table unavailable"]);
    expect(log).toHaveBeenCalledWith("tasks table unavailable");
    expect(seen).toHaveLength(0);
  });

  it("the report's date is the mocked clock's local date (slice(0, 10))", async () => {
    const { sender } = makeSender();
    const report = await runDailyDigest(
      makeDeps({ now: () => "2026-01-01T23:59:59.999Z", sender }),
    );
    expect(report.date).toBe("2026-01-01");
  });
});
