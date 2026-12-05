import { describe, expect, it } from "vitest";
import { STUB_FIXTURE_PASSWORD, createStubData, type StubStorage } from "./stub";
import { PROPOSAL_REASON_MAX_LENGTH } from "./proposal-types";
import type { GroundworkConnectivity } from "./types";

/** Map-backed storage for deterministic control over persistence. */
function fakeStorage(): StubStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

/** Deterministic manual connectivity (proposals stay online-managed). */
function manualConnectivity(
  online: boolean,
): GroundworkConnectivity & { setOnline(online: boolean): void } {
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

const PM = "pm@groundwork.test";
const GARDENER = "gardener@groundwork.test";
const LAWN = "lawn@groundwork.test";

describe("stub proposals (F-064, spec AC 1/2/3/4)", () => {
  async function layerWith(online = true) {
    return createStubData({
      storage: fakeStorage(),
      now: () => "2026-12-05T09:00:00.000Z",
      connectivity: manualConnectivity(online),
    });
  }

  async function signInAs(
    layer: Awaited<ReturnType<typeof layerWith>>,
    email: string,
  ) {
    const signedIn = await layer.auth.signIn(email, STUB_FIXTURE_PASSWORD);
    if (!signedIn.ok) throw new Error(`fixture ${email} sign-in failed`);
    return layer;
  }

  /** Seeds one schedule as the PM and files a change proposal against it
   * as the gardener, returning both ids. */
  async function seededChangeProposal(
    layer: Awaited<ReturnType<typeof layerWith>>,
  ) {
    await signInAs(layer, PM);
    const created = await layer.schedules.createSchedule({
      title: "Rose deadheading",
      team: "gardening",
      seasonStart: "2026-03-02",
      seasonEnd: "2026-03-29",
      intervalWeeks: 1,
      weekdays: [1],
    });
    if (!created.ok) throw new Error("createSchedule refused a valid schedule");
    await signInAs(layer, GARDENER);
    const proposed = await layer.proposals.createProposal({
      kind: "change",
      targetScheduleId: created.schedule.id,
      payload: { intervalWeeks: 2 },
    });
    if (!proposed.ok) throw new Error(`createProposal refused: ${proposed.message}`);
    return { scheduleId: created.schedule.id, proposalId: proposed.proposal.id };
  }

  it("a member proposes a change; it lands pending in the PM's list and the proposer's own list (AC 1)", async () => {
    const layer = await layerWith();
    await signInAs(layer, PM);
    const created = await layer.schedules.createSchedule({
      title: "Rose deadheading",
      seasonStart: "2026-03-02",
      seasonEnd: "2026-03-29",
      intervalWeeks: 1,
      weekdays: [1],
    });
    if (!created.ok) throw new Error("createSchedule refused a valid schedule");
    await signInAs(layer, GARDENER);
    const proposed = await layer.proposals.createProposal({
      kind: "change",
      targetScheduleId: created.schedule.id,
      payload: { intervalWeeks: 2 },
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    expect(proposed.proposal.status).toBe("pending");
    expect(proposed.proposal.proposer).toBe(GARDENER);
    expect(proposed.proposal.kind).toBe("change");
    expect(proposed.proposal.targetScheduleId).toBe(created.schedule.id);

    // The proposer sees the proposal (own list) with status pending.
    const own = await layer.proposals.listProposals();
    expect(own.ok).toBe(true);
    if (!own.ok) return;
    expect(own.proposals.map((row) => row.id)).toContain(proposed.proposal.id);
    expect(own.proposals[0]?.status).toBe("pending");

    // The PM sees it in the pending list too (the PM sees all).
    await signInAs(layer, PM);
    const pmList = await layer.proposals.listProposals();
    expect(pmList.ok).toBe(true);
    if (!pmList.ok) return;
    const pending = pmList.proposals.find(
      (row) => row.id === proposed.proposal.id,
    );
    expect(pending?.status).toBe("pending");
  });

  it("a member may propose a new schedule; the PM does not see other members' decided rows but the proposer does (deliverable 2 visibility)", async () => {
    const layer = await layerWith();
    await signInAs(layer, GARDENER);
    const proposed = await layer.proposals.createProposal({
      kind: "new",
      payload: {
        title: "Hedge trimming",
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    if (!proposed.ok) throw new Error(`createProposal refused: ${proposed.message}`);
    await signInAs(layer, LAWN);
    // The lawn member (signed in, not the proposer) sees pending proposals.
    const lawnList = await layer.proposals.listProposals();
    if (!lawnList.ok) throw new Error("listProposals refused");
    expect(lawnList.proposals.map((row) => row.id)).toContain(
      proposed.proposal.id,
    );
    // The PM rejects it; the lawn member no longer sees it, the proposer does.
    await signInAs(layer, PM);
    const rejected = await layer.proposals.rejectProposal(
      proposed.proposal.id,
      "Out of scope for this season",
    );
    expect(rejected.ok).toBe(true);
    await signInAs(layer, LAWN);
    const lawnAfter = await layer.proposals.listProposals();
    if (!lawnAfter.ok) throw new Error("listProposals refused");
    expect(lawnAfter.proposals.map((row) => row.id)).not.toContain(
      proposed.proposal.id,
    );
    await signInAs(layer, GARDENER);
    const own = await layer.proposals.listProposals();
    if (!own.ok) throw new Error("listProposals refused");
    const decided = own.proposals.find(
      (row) => row.id === proposed.proposal.id,
    );
    expect(decided?.status).toBe("rejected");
  });

  it("PM approval of a new-schedule proposal creates the schedule through the F-062 seam with the proposalId recorded (AC 2, audited application)", async () => {
    const layer = await layerWith();
    await signInAs(layer, GARDENER);
    const proposed = await layer.proposals.createProposal({
      kind: "new",
      payload: {
        title: "Hedge trimming",
        team: "gardening",
        specialtyTags: ["hedges"],
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    if (!proposed.ok) throw new Error(`createProposal refused: ${proposed.message}`);
    await signInAs(layer, PM);
    const approved = await layer.proposals.approveProposal(proposed.proposal.id);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.proposal.status).toBe("approved");
    expect(approved.proposal.decisionBy).toBe(PM);
    expect(approved.proposal.decisionAt).toBe("2026-12-05T09:00:00.000Z");
    // The payload applied through the SAME createSchedule the PM uses: the
    // schedule exists, carries the payload, and records the provenance.
    expect(approved.schedule?.title).toBe("Hedge trimming");
    const read = await layer.schedules.getSchedule(approved.schedule!.id);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.schedule.originProposalId).toBe(proposed.proposal.id);
    expect(read.schedule.createdBy).toBe(PM);
    // The created schedule shows in the active listing (ordinary schedule).
    const listed = await layer.schedules.listSchedules();
    if (!listed.ok) throw new Error("listSchedules refused");
    expect(listed.schedules.map((row) => row.id)).toContain(
      approved.schedule!.id,
    );
  });

  it("PM approval of a change proposal updates the target schedule through the F-062 seam with the proposalId recorded (AC 2)", async () => {
    const layer = await layerWith();
    const { scheduleId, proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, PM);
    const approved = await layer.proposals.approveProposal(proposalId);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.schedule?.intervalWeeks).toBe(2);
    const read = await layer.schedules.getSchedule(scheduleId);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    // Unchanged fields survive; the applied field took; provenance recorded.
    expect(read.schedule.title).toBe("Rose deadheading");
    expect(read.schedule.intervalWeeks).toBe(2);
    expect(read.schedule.originProposalId).toBe(proposalId);
    expect(read.schedule.editedBy).toBe(PM);
  });

  it("PM rejection keeps the proposal visible with decisionBy/At + reason and leaves the schedule untouched (AC 2, §7.17 correct-forward)", async () => {
    const layer = await layerWith();
    const { scheduleId, proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, PM);
    const rejected = await layer.proposals.rejectProposal(
      proposalId,
      "Twice a season is too sparse for the rose beds",
    );
    expect(rejected.ok).toBe(true);
    if (!rejected.ok) return;
    expect(rejected.proposal.status).toBe("rejected");
    expect(rejected.proposal.decisionBy).toBe(PM);
    expect(rejected.proposal.decisionAt).toBe("2026-12-05T09:00:00.000Z");
    expect(rejected.proposal.decisionReason).toBe(
      "Twice a season is too sparse for the rose beds",
    );
    // The rejected proposal stays visible (correct-forward: nothing deleted)
    // in the proposer's own list and the PM's full list.
    const pmList = await layer.proposals.listProposals();
    if (!pmList.ok) throw new Error("listProposals refused");
    expect(
      pmList.proposals.find((row) => row.id === proposalId)?.status,
    ).toBe("rejected");
    // The target schedule was never touched.
    const read = await layer.schedules.getSchedule(scheduleId);
    if (!read.ok) throw new Error("getSchedule refused");
    expect(read.schedule.intervalWeeks).toBe(1);
    expect(read.schedule.originProposalId).toBeUndefined();
  });

  it("role gating is fail-closed: a gardening member's approve/reject attempt is refused and nothing changes (AC 3)", async () => {
    const layer = await layerWith();
    const { scheduleId, proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, GARDENER);
    const approve = await layer.proposals.approveProposal(proposalId);
    expect(approve.ok).toBe(false);
    if (!approve.ok) expect(approve.reason).toBe("unauthorized");
    const reject = await layer.proposals.rejectProposal(proposalId, "no");
    expect(reject.ok).toBe(false);
    if (!reject.ok) expect(reject.reason).toBe("unauthorized");
    // Nothing changed: the proposal is still pending, the schedule intact.
    await signInAs(layer, PM);
    const pmList = await layer.proposals.listProposals();
    if (!pmList.ok) throw new Error("listProposals refused");
    expect(
      pmList.proposals.find((row) => row.id === proposalId)?.status,
    ).toBe("pending");
    const read = await layer.schedules.getSchedule(scheduleId);
    if (!read.ok) throw new Error("getSchedule refused");
    expect(read.schedule.intervalWeeks).toBe(1);
  });

  it("role gating is fail-closed: a lawn member's approve/reject attempt is refused (AC 3, both member roles)", async () => {
    const layer = await layerWith();
    const { proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, LAWN);
    const approve = await layer.proposals.approveProposal(proposalId);
    expect(approve.ok).toBe(false);
    if (!approve.ok) expect(approve.reason).toBe("unauthorized");
    const reject = await layer.proposals.rejectProposal(proposalId, "no");
    expect(reject.ok).toBe(false);
    if (!reject.ok) expect(reject.reason).toBe("unauthorized");
  });

  it("transitions are pinned: a decided proposal cannot be decided again (deliverable 4: no other transitions)", async () => {
    const layer = await layerWith();
    const { proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, PM);
    const approved = await layer.proposals.approveProposal(proposalId);
    expect(approved.ok).toBe(true);
    const reApprove = await layer.proposals.approveProposal(proposalId);
    expect(reApprove.ok).toBe(false);
    if (!reApprove.ok) {
      expect(reApprove.reason).toBe("invalid-input");
      expect(reApprove.message).toBe("The proposal was already decided");
    }
    const rejectAfter = await layer.proposals.rejectProposal(proposalId, "no");
    expect(rejectAfter.ok).toBe(false);
    if (!rejectAfter.ok) expect(rejectAfter.reason).toBe("invalid-input");
  });

  it("offline: proposal create/approve/reject refuse with `unavailable` (AC 4)", async () => {
    const layer = await layerWith(false);
    // The PM is signed in, so the role gate passes and the offline gate is
    // what refuses each op (the member roles' refusals are the AC 3 tests).
    await signInAs(layer, PM);
    const proposed = await layer.proposals.createProposal({
      kind: "new",
      payload: {
        title: "Hedge trimming",
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    expect(proposed.ok).toBe(false);
    if (!proposed.ok) {
      expect(proposed.reason).toBe("unavailable");
      expect(proposed.message).toContain("online");
    }
    const approved = await layer.proposals.approveProposal("proposal-0001");
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.reason).toBe("unavailable");
    const rejected = await layer.proposals.rejectProposal(
      "proposal-0001",
      "no",
    );
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.reason).toBe("unavailable");
    const listed = await layer.proposals.listProposals();
    expect(listed.ok).toBe(false);
    if (!listed.ok) expect(listed.reason).toBe("unavailable");
  });

  it("a change proposal to a missing schedule is refused (invalid-input); a new proposal with a target is refused", async () => {
    const layer = await layerWith();
    await signInAs(layer, GARDENER);
    const missingTarget = await layer.proposals.createProposal({
      kind: "change",
      targetScheduleId: "schedule-9999",
      payload: { intervalWeeks: 2 },
    });
    expect(missingTarget.ok).toBe(false);
    if (!missingTarget.ok) {
      expect(missingTarget.reason).toBe("invalid-input");
      expect(missingTarget.message).toBe("No schedule found for this id");
    }
    const noTarget = await layer.proposals.createProposal({
      kind: "change",
      payload: { intervalWeeks: 2 },
    });
    expect(noTarget.ok).toBe(false);
    if (!noTarget.ok) expect(noTarget.reason).toBe("invalid-input");
    const withTarget = await layer.proposals.createProposal({
      kind: "new",
      targetScheduleId: "schedule-0001",
      payload: {
        title: "Hedge trimming",
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    expect(withTarget.ok).toBe(false);
    if (!withTarget.ok) expect(withTarget.reason).toBe("invalid-input");
    const badPayload = await layer.proposals.createProposal({
      kind: "new",
      payload: {
        title: "",
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    expect(badPayload.ok).toBe(false);
    if (!badPayload.ok) expect(badPayload.reason).toBe("invalid-input");
  });

  it("a rejection without a reason is refused (the audit trail needs the why)", async () => {
    const layer = await layerWith();
    const { proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, PM);
    const blank = await layer.proposals.rejectProposal(proposalId, "   ");
    expect(blank.ok).toBe(false);
    if (!blank.ok) expect(blank.reason).toBe("invalid-input");
  });

  it("signed-out callers are refused on every proposals operation", async () => {
    const layer = await layerWith();
    const created = await layer.proposals.createProposal({
      kind: "new",
      payload: {
        title: "Hedge trimming",
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    expect(created.ok).toBe(false);
    if (!created.ok) expect(created.reason).toBe("unauthorized");
    const listed = await layer.proposals.listProposals();
    expect(listed.ok).toBe(false);
    if (!listed.ok) expect(listed.reason).toBe("unauthorized");
    const approved = await layer.proposals.approveProposal("proposal-0001");
    expect(approved.ok).toBe(false);
    if (!approved.ok) expect(approved.reason).toBe("unauthorized");
    const rejected = await layer.proposals.rejectProposal("proposal-0001", "no");
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.reason).toBe("unauthorized");
  });

  // gv-tester adversarial additions (F-064) — boundary values, the
  // retired-target window the seam's code comment promises, and the PM
  // self-proposal path the spec's HUMAN REVIEW note pins as allowed.

  it("rejection reason boundary: exactly 500 characters is accepted, 501 refused with the proposal still pending (PROPOSAL_REASON_MAX_LENGTH)", async () => {
    const layer = await layerWith();
    const { proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, PM);

    // 501 characters: refused, nothing recorded.
    const tooLong = await layer.proposals.rejectProposal(
      proposalId,
      "x".repeat(PROPOSAL_REASON_MAX_LENGTH + 1),
    );
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) {
      expect(tooLong.reason).toBe("invalid-input");
      expect(tooLong.message).toBe(
        "Keep the reason within 500 characters",
      );
    }
    const stillPending = await layer.proposals.listProposals();
    if (!stillPending.ok) throw new Error("listProposals refused");
    expect(
      stillPending.proposals.find((row) => row.id === proposalId)?.status,
    ).toBe("pending");

    // Exactly 500 characters: accepted (the boundary is inclusive).
    const atLimit = await layer.proposals.rejectProposal(
      proposalId,
      "y".repeat(PROPOSAL_REASON_MAX_LENGTH),
    );
    expect(atLimit.ok).toBe(true);
    if (!atLimit.ok) return;
    expect(atLimit.proposal.decisionReason).toBe("y".repeat(PROPOSAL_REASON_MAX_LENGTH));
    expect(atLimit.proposal.status).toBe("rejected");
  });

  it("a change proposal whose target was retired after filing still applies on approval (§7.17: retired stays editable, getSchedule resolves retired rows)", async () => {
    const layer = await layerWith();
    const { scheduleId, proposalId } = await seededChangeProposal(layer);
    await signInAs(layer, PM);
    const retired = await layer.schedules.retireSchedule(scheduleId);
    if (!retired.ok) throw new Error(`retireSchedule refused: ${retired.message}`);
    const approved = await layer.proposals.approveProposal(proposalId);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.schedule?.intervalWeeks).toBe(2);
    const read = await layer.schedules.getSchedule(scheduleId);
    if (!read.ok) throw new Error("getSchedule refused");
    expect(read.schedule.retired).toBe(true);
    expect(read.schedule.originProposalId).toBe(proposalId);
  });

  it("the PM may propose AND approve their own proposal (the spec HUMAN REVIEW conservative default) — audited with decisionBy visible", async () => {
    const layer = await layerWith();
    await signInAs(layer, PM);
    const proposed = await layer.proposals.createProposal({
      kind: "new",
      payload: {
        title: "PM-proposed hedge trim",
        seasonStart: "2026-04-01",
        seasonEnd: "2026-09-30",
        intervalWeeks: 2,
        weekdays: [3],
      },
    });
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    expect(proposed.proposal.proposer).toBe(PM);
    const approved = await layer.proposals.approveProposal(proposed.proposal.id);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.proposal.decisionBy).toBe(PM);
    expect(approved.proposal.proposer).toBe(PM);
    expect(approved.schedule?.originProposalId).toBe(proposed.proposal.id);
  });
});
