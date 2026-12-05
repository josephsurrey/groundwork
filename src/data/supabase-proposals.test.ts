import { describe, expect, it, vi } from "vitest";
import { createSupabaseData } from "./supabase";
import type { SupabaseDataClient } from "./supabase";
import { PROPOSAL_REASON_MAX_LENGTH } from "./proposal-types";
import type {
  SupabaseAuthSession,
  SupabaseProposalInsert,
  SupabaseProposalRow,
  SupabaseScheduleRow,
} from "./supabase-client";
import type { GroundworkConnectivity } from "./types";

const CONFIG = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: "anon-key",
};

/** Deterministic manual connectivity (proposals stay online-managed). */
function manualConnectivity(online: boolean): GroundworkConnectivity & {
  setOnline(online: boolean): void;
} {
  let state = online;
  return {
    get online() {
      return state;
    },
    setOnline(next: boolean) {
      state = next;
    },
    onChange: () => () => {},
  };
}

function pmSession(): SupabaseAuthSession {
  // app_metadata.role is the authoritative role source (F-003 amendment,
  // 2026-11-30); user_metadata is display-only.
  return {
    user: {
      email: "pm@groundwork.test",
      app_metadata: { role: "property-manager" },
      user_metadata: { display_name: "Pat Manager", role: "gardening-team" },
    },
  };
}

function gardenerSession(): SupabaseAuthSession {
  return {
    user: {
      email: "gardener@groundwork.test",
      app_metadata: { role: "gardening-team" },
    },
  };
}

function lawnSession(): SupabaseAuthSession {
  return {
    user: {
      email: "lawn@groundwork.test",
      app_metadata: { role: "lawn-team" },
    },
  };
}

/**
 * A stateful mock (no network): proposal/schedule rows land in memory and
 * selects filter by the accumulated eq pairs at await time — the
 * server-truth behavior the real tables give (the supabase-schedules.test
 * mock pattern, F-062).
 */
function mockClient(
  options: {
    session?: SupabaseAuthSession | null;
    /** Shared row arrays (the visibility test reads the same server truth
     * from two sessions). */
    proposalRows?: SupabaseProposalRow[];
  } = {},
) {
  const getSession = vi.fn(() =>
    Promise.resolve({
      data: { session: options.session ?? null },
      error: null,
    }),
  );
  const proposalRows = options.proposalRows ?? [];
  const scheduleRows: SupabaseScheduleRow[] = [];

  const proposalInsert = vi.fn((row: SupabaseProposalInsert) => {
    proposalRows.push(row);
    return Promise.resolve({ error: null });
  });

  const proposalUpdate = vi.fn(
    (changes: Partial<SupabaseProposalInsert>) => {
      const pairs: Array<[string, string | boolean]> = [];
      const updateQuery = {
        eq(column: string, value: string | boolean) {
          pairs.push([column, value]);
          return updateQuery;
        },
        then(
          onFulfilled: (value: { error: null }) => unknown,
          onRejected: (reason: unknown) => unknown,
        ) {
          for (const row of proposalRows) {
            if (
              pairs.every(
                ([column, value]) =>
                  (row as unknown as Record<string, unknown>)[column] === value,
              )
            ) {
              Object.assign(row, changes);
            }
          }
          return Promise.resolve({ error: null }).then(onFulfilled, onRejected);
        },
      };
      return updateQuery;
    },
  );

  /** A select query over a live row array, filtering by the eq pairs. */
  function selectQuery(rows: Array<object>) {
    const pairs: Array<[string, unknown]> = [];
    const query = {
      eq(column: string, value: string | boolean | number) {
        pairs.push([column, value]);
        return query;
      },
      order() {
        return query;
      },
      then(
        onFulfilled: (value: {
          data: Array<Record<string, unknown>>;
          error: null;
        }) => unknown,
        onRejected: (reason: unknown) => unknown,
      ) {
        const result = rows.filter((row) =>
          pairs.every(
            ([column, value]) =>
              (row as Record<string, unknown>)[column] === value,
          ),
        ) as Array<Record<string, unknown>>;
        pairs.length = 0;
        return Promise.resolve({ data: result, error: null }).then(
          onFulfilled,
          onRejected,
        );
      },
    };
    return query;
  }

  const scheduleInsert = vi.fn((row: SupabaseScheduleRow) => {
    scheduleRows.push(row);
    return Promise.resolve({ error: null });
  });

  const scheduleUpdate = vi.fn((changes: Partial<SupabaseScheduleRow>) => {
    const pairs: Array<[string, string | boolean]> = [];
    const updateQuery = {
      eq(column: string, value: string | boolean) {
        pairs.push([column, value]);
        return updateQuery;
      },
      then(
        onFulfilled: (value: { error: null }) => unknown,
        onRejected: (reason: unknown) => unknown,
      ) {
        for (const row of scheduleRows) {
          if (
            pairs.every(
              ([column, value]) =>
                (row as unknown as Record<string, unknown>)[column] === value,
            )
          ) {
            Object.assign(row, changes);
          }
        }
        return Promise.resolve({ error: null }).then(onFulfilled, onRejected);
      },
    };
    return updateQuery;
  });

  const from = vi.fn((table: string) => {
    if (table === "proposals") {
      return {
        insert: proposalInsert,
        select: () => selectQuery(proposalRows),
        update: proposalUpdate,
      };
    }
    if (table === "schedules") {
      return {
        insert: scheduleInsert,
        select: () => selectQuery(scheduleRows),
        update: scheduleUpdate,
      };
    }
    // tasks / task_events: inserts land, selects filter live.
    const rows: Array<Record<string, unknown>> = [];
    return {
      insert: vi.fn((row: Record<string, unknown>) => {
        rows.push(row);
        return Promise.resolve({ error: null });
      }),
      select: () => selectQuery(rows),
      update: vi.fn(() => Promise.resolve({ error: null })),
    };
  });

  const client: SupabaseDataClient = {
    auth: {
      signInWithPassword: vi.fn(),
      signOut: vi.fn(),
      getSession,
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: from as unknown as SupabaseDataClient["from"],
    storage: { from: vi.fn() },
  };
  return {
    client,
    createClient: vi.fn(() => client),
    proposalInsert,
    proposalUpdate,
    proposalRows,
    scheduleInsert,
    scheduleUpdate,
    scheduleRows,
    getSession,
  };
}

const NEW_PROPOSAL_INPUT = {
  kind: "new" as const,
  payload: {
    title: "Hedge trimming",
    team: "gardening" as const,
    seasonStart: "2026-04-01",
    seasonEnd: "2026-09-30",
    intervalWeeks: 2,
    weekdays: [3 as const],
  },
};

describe("supabase proposals adapter (F-064, mocked client)", () => {
  function signedInLayer(
    session: SupabaseAuthSession | null,
    online = true,
  ) {
    const mock = mockClient({ session });
    const layer = createSupabaseData(CONFIG, {
      createClient: mock.createClient,
      connectivity: manualConnectivity(online),
    });
    return { layer, mock };
  }

  it("a member files a proposal: village-scoped insert row, self-attributed, pending (AC 1)", async () => {
    const { layer, mock } = signedInLayer(gardenerSession());
    const created = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(mock.proposalInsert).toHaveBeenCalledTimes(1);
    const row = mock.proposalInsert.mock.calls[0]?.[0] as SupabaseProposalInsert;
    expect(row).toMatchObject({
      village_key: "default",
      proposer: "gardener@groundwork.test",
      kind: "new",
      status: "pending",
      payload: {
        title: "Hedge trimming",
        team: "gardening",
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    // The proposal round-trips into the proposer's own list, status pending.
    const listed = await layer.proposals.listProposals();
    if (!listed.ok) throw new Error("list refused");
    expect(listed.proposals).toHaveLength(1);
    expect(listed.proposals[0]?.status).toBe("pending");
  });

  it("PM approval of a new proposal applies the payload through the SAME schedule seam (createSchedule) with the proposalId recorded on the row (AC 2, audited application)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    const approved = await layer.proposals.approveProposal(filed.proposal.id);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    // The schedule row was written through createSchedule — the F-062
    // method — with the proposal's payload and the proposalId provenance.
    expect(mock.scheduleInsert).toHaveBeenCalledTimes(1);
    expect(mock.scheduleRows[0]).toMatchObject({
      village_key: "default",
      title: "Hedge trimming",
      interval_weeks: 2,
      weekdays: [3],
      origin_proposal_id: filed.proposal.id,
    });
    // The decision is audited on the proposal row.
    expect(mock.proposalUpdate).toHaveBeenCalledTimes(1);
    expect(mock.proposalRows[0]).toMatchObject({
      status: "approved",
      decision_by: "pm@groundwork.test",
      decision_reason: null,
    });
    expect(mock.proposalRows[0]?.decision_at).toBeTruthy();
    expect(approved.proposal.status).toBe("approved");
    expect(approved.schedule?.title).toBe("Hedge trimming");
  });

  it("PM approval of a change proposal applies the payload through the SAME schedule seam (updateSchedule) with the proposalId recorded (AC 2)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    // The target schedule exists (0007 shape — no provenance column set).
    mock.scheduleRows.push({
      id: "schedule-1",
      village_key: "default",
      title: "Rose deadheading",
      team: "gardening",
      specialty_tags: ["roses"],
      zone_id: null,
      season_start: "2026-03-02",
      season_end: "2026-03-29",
      interval_weeks: 1,
      weekdays: [1],
      created_by: "pm@groundwork.test",
      created_at: "2026-12-01T09:00:00.000Z",
      edited_by: null,
      edited_at: null,
      origin_proposal_id: null,
      retired: false,
    });
    const filed = await layer.proposals.createProposal({
      kind: "change",
      targetScheduleId: "schedule-1",
      payload: { intervalWeeks: 2 },
    });
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    const approved = await layer.proposals.approveProposal(filed.proposal.id);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    // updateSchedule — the F-062 method — wrote the applied field plus the
    // proposalId provenance; nothing else changed.
    expect(mock.scheduleUpdate).toHaveBeenCalledTimes(1);
    const changes = mock.scheduleUpdate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(changes).toMatchObject({
      interval_weeks: 2,
      origin_proposal_id: filed.proposal.id,
      edited_by: "pm@groundwork.test",
    });
    expect(changes.title).toBeUndefined();
    expect(approved.schedule?.intervalWeeks).toBe(2);
  });

  it("PM rejection records decisionBy/At + reason on the row and keeps the proposal listed; the schedule is untouched (AC 2, §7.17 correct-forward)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    const rejected = await layer.proposals.rejectProposal(
      filed.proposal.id,
      "Out of scope for this season",
    );
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
    expect(mock.proposalRows[0]).toMatchObject({
      status: "rejected",
      decision_by: "pm@groundwork.test",
      decision_reason: "Out of scope for this season",
    });
    expect(rejected.proposal.decisionReason).toBe(
      "Out of scope for this season",
    );
    // Decided rows stay listed (correct-forward — nothing deleted).
    const listed = await layer.proposals.listProposals();
    if (!listed.ok) throw new Error("list refused");
    expect(listed.proposals).toHaveLength(1);
    expect(listed.proposals[0]?.status).toBe("rejected");
  });

  it("role gating is fail-closed: a gardening member's approve/reject attempt is refused and no table is written (AC 3)", async () => {
    const { layer, mock } = signedInLayer(gardenerSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    const approved = await layer.proposals.approveProposal(filed.proposal.id);
    expect(approved).toMatchObject({ ok: false, reason: "unauthorized" });
    const rejected = await layer.proposals.rejectProposal(
      filed.proposal.id,
      "no",
    );
    expect(rejected).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
    expect(mock.proposalUpdate).not.toHaveBeenCalled();
    // The proposal is still pending after the refused attempts.
    expect(mock.proposalRows[0]?.status).toBe("pending");
  });

  it("offline: proposal create/approve/reject refuse with `unavailable` (AC 4)", async () => {
    const { layer, mock } = signedInLayer(pmSession(), false);
    const created = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    expect(created).toMatchObject({ ok: false, reason: "unavailable" });
    const approved = await layer.proposals.approveProposal("proposal-1");
    expect(approved).toMatchObject({ ok: false, reason: "unavailable" });
    const rejected = await layer.proposals.rejectProposal("proposal-1", "no");
    expect(rejected).toMatchObject({ ok: false, reason: "unavailable" });
    const listed = await layer.proposals.listProposals();
    expect(listed).toMatchObject({ ok: false, reason: "unavailable" });
    expect(mock.proposalInsert).not.toHaveBeenCalled();
    expect(mock.proposalUpdate).not.toHaveBeenCalled();
  });

  it("listProposals filters at the seam: a member sees own + pending, the PM sees all (deliverable 2)", async () => {
    // Seed: one pending (other member) + one rejected (other member).
    const { layer, mock } = signedInLayer(pmSession());
    await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    mock.proposalRows.push({
      id: "proposal-other",
      village_key: "default",
      proposer: "lawn@groundwork.test",
      kind: "new",
      target_schedule_id: null,
      payload: {},
      status: "rejected",
      decision_by: "pm@groundwork.test",
      decision_at: "2026-12-04T09:00:00.000Z",
      decision_reason: "Not this season",
      created_at: "2026-12-03T09:00:00.000Z",
    });
    // The PM sees both.
    const pmList = await layer.proposals.listProposals();
    if (!pmList.ok) throw new Error("list refused");
    expect(pmList.proposals).toHaveLength(2);
    // The gardener sees the pending one and their own — not the lawn
    // member's decided row.
    const memberMock = mockClient({
      session: gardenerSession(),
      proposalRows: mock.proposalRows,
    });
    const memberClientLayer = createSupabaseData(CONFIG, {
      createClient: memberMock.createClient,
      connectivity: manualConnectivity(true),
    });
    const memberList = await memberClientLayer.proposals.listProposals();
    if (!memberList.ok) throw new Error("list refused");
    expect(memberList.proposals.map((row) => row.id)).toEqual([
      mock.proposalRows[0]?.id,
    ]);
  });

  it("a decided proposal cannot be decided again (deliverable 4: no other transitions)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    expect((await layer.proposals.rejectProposal(filed.proposal.id, "no")).ok).toBe(
      true,
    );
    const reApprove = await layer.proposals.approveProposal(filed.proposal.id);
    expect(reApprove).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "The proposal was already decided",
    });
    const reReject = await layer.proposals.rejectProposal(
      filed.proposal.id,
      "again",
    );
    expect(reReject).toMatchObject({ ok: false, reason: "invalid-input" });
    // The first decision's audit fields stand (never overwritten).
    expect(mock.proposalRows[0]?.decision_reason).toBe("no");
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
  });

  it("an unknown proposal id refuses not-found; a rejection without a reason refuses invalid-input", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    expect(await layer.proposals.approveProposal("proposal-9999")).toMatchObject(
      { ok: false, reason: "not-found" },
    );
    expect(await layer.proposals.rejectProposal("proposal-9999", "why")).toMatchObject(
      { ok: false, reason: "not-found" },
    );
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    expect(await layer.proposals.rejectProposal(filed.proposal.id, "  ")).toMatchObject(
      { ok: false, reason: "invalid-input" },
    );
    expect(mock.proposalUpdate).not.toHaveBeenCalled();
  });

  it("signed-out callers are refused on every proposals operation", async () => {
    const { layer, mock } = signedInLayer(null);
    const created = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    expect(created).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(await layer.proposals.listProposals()).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(await layer.proposals.approveProposal("proposal-1")).toMatchObject({
      ok: false,
      reason: "unauthorized",
    });
    expect(await layer.proposals.rejectProposal("proposal-1", "no")).toMatchObject(
      { ok: false, reason: "unauthorized" },
    );
    expect(mock.proposalInsert).not.toHaveBeenCalled();
  });

  // gv-tester adversarial additions (F-064) — the reason-length boundary and
  // the retired-target approval window on the Supabase adapter too (the
  // constant is shared, but each adapter re-implements the check).

  it("rejection reason boundary: exactly 500 characters recorded, 501 refused before any write (PROPOSAL_REASON_MAX_LENGTH)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);

    const tooLong = await layer.proposals.rejectProposal(
      filed.proposal.id,
      "x".repeat(PROPOSAL_REASON_MAX_LENGTH + 1),
    );
    expect(tooLong).toMatchObject({
      ok: false,
      reason: "invalid-input",
      message: "Keep the reason within 500 characters",
    });
    // The refusal happened before any table write; the row is still pending.
    expect(mock.proposalUpdate).not.toHaveBeenCalled();
    expect(mock.proposalRows[0]?.status).toBe("pending");

    const atLimit = await layer.proposals.rejectProposal(
      filed.proposal.id,
      "y".repeat(PROPOSAL_REASON_MAX_LENGTH),
    );
    expect(atLimit.ok).toBe(true);
    if (!atLimit.ok) return;
    expect(mock.proposalRows[0]?.decision_reason).toBe(
      "y".repeat(PROPOSAL_REASON_MAX_LENGTH),
    );
    expect(atLimit.proposal.decisionReason).toBe("y".repeat(PROPOSAL_REASON_MAX_LENGTH));
  });

  it("a change proposal whose target was retired still applies on approval (§7.17: retired stays editable)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    mock.scheduleRows.push({
      id: "schedule-1",
      village_key: "default",
      title: "Rose deadheading",
      team: "gardening",
      specialty_tags: ["roses"],
      zone_id: null,
      season_start: "2026-03-02",
      season_end: "2026-03-29",
      interval_weeks: 1,
      weekdays: [1],
      created_by: "pm@groundwork.test",
      created_at: "2026-12-01T09:00:00.000Z",
      edited_by: null,
      edited_at: null,
      origin_proposal_id: null,
      retired: true,
    });
    const filed = await layer.proposals.createProposal({
      kind: "change",
      targetScheduleId: "schedule-1",
      payload: { intervalWeeks: 2 },
    });
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    const approved = await layer.proposals.approveProposal(filed.proposal.id);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(mock.scheduleUpdate).toHaveBeenCalledTimes(1);
    expect(mock.scheduleUpdate.mock.calls[0]?.[0]).toMatchObject({
      interval_weeks: 2,
      origin_proposal_id: filed.proposal.id,
    });
    expect(approved.schedule?.intervalWeeks).toBe(2);
  });

  it("re-approving a new proposal after a failed decision record does not duplicate the schedule (the origin_proposal_id idempotence key)", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    // The earlier apply landed but its decision record failed: a schedule
    // stamped with the proposalId exists while the proposal is still
    // pending (the apply-then-record window, server-side).
    mock.scheduleRows.push({
      id: "schedule-early",
      village_key: "default",
      title: "Hedge trimming",
      team: "gardening",
      specialty_tags: [],
      zone_id: null,
      season_start: "2026-04-01",
      season_end: "2026-09-30",
      interval_weeks: 2,
      weekdays: [3],
      created_by: "pm@groundwork.test",
      created_at: "2026-12-05T09:00:00.000Z",
      edited_by: null,
      edited_at: null,
      origin_proposal_id: filed.proposal.id,
      retired: false,
    });
    const again = await layer.proposals.approveProposal(filed.proposal.id);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    // No second create: the stamped schedule IS the earlier application,
    // refetched through the seam's getSchedule instead of re-created.
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
    expect(mock.scheduleUpdate).not.toHaveBeenCalled();
    expect(mock.scheduleRows).toHaveLength(1);
    expect(again.schedule?.id).toBe("schedule-early");
    // The decision records this time — the proposal leaves pending.
    expect(mock.proposalRows[0]).toMatchObject({ status: "approved" });
    expect(again.proposal.status).toBe("approved");
  });

  it("a proposal decided concurrently is not re-recorded: the decision write's pending predicate refuses instead of overwriting", async () => {
    const { layer, mock } = signedInLayer(pmSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    if (!filed.ok) throw new Error(`create refused: ${filed.message}`);
    // A concurrent decider wins between this PM's read and write: the row
    // flips to decided before the decision UPDATE lands — the write-time
    // predicate matches nothing (the pending check above only read it).
    const original = mock.proposalUpdate.getMockImplementation();
    if (original === undefined) throw new Error("no update implementation");
    mock.proposalUpdate.mockImplementationOnce((changes) => {
      Object.assign(mock.proposalRows[0] ?? {}, {
        status: "rejected",
        decision_by: "other.pm@groundwork.test",
        decision_at: "2026-12-05T09:00:00.000Z",
        decision_reason: "decided first",
      });
      return original(changes);
    });
    const approved = await layer.proposals.approveProposal(filed.proposal.id);
    expect(approved.ok).toBe(false);
    if (approved.ok) return;
    expect(approved.message).toBe("The proposal was already decided");
    // The first decision's audit is intact — not overwritten. The apply
    // already happened (apply-first semantics; acknowledged in the report).
    expect(mock.proposalRows[0]).toMatchObject({
      status: "rejected",
      decision_by: "other.pm@groundwork.test",
    });
    expect(mock.scheduleInsert).toHaveBeenCalledTimes(1);
  });

  it("role gating is fail-closed: a lawn member's approve/reject attempt is refused (AC 3, both member roles — F-066 probe)", async () => {
    // The shipped supabase gating test only exercised the gardening member;
    // F-064 AC 3 reads "a gardening/lawn approve/reject attempt is refused
    // on both adapters". Lawn files fine (any signed-in staff proposes) and
    // then must fail to decide, with nothing written (fail-closed, first).
    const { layer, mock } = signedInLayer(lawnSession());
    const filed = await layer.proposals.createProposal(NEW_PROPOSAL_INPUT);
    expect(filed.ok).toBe(true);
    const approved = await layer.proposals.approveProposal("proposal-1");
    expect(approved).toMatchObject({ ok: false, reason: "unauthorized" });
    const rejected = await layer.proposals.rejectProposal("proposal-1", "no");
    expect(rejected).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(mock.scheduleInsert).not.toHaveBeenCalled();
    expect(mock.proposalUpdate).not.toHaveBeenCalled();
    expect(mock.proposalRows[0]?.status).toBe("pending");
  });
});
