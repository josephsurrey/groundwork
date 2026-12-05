import type {
  GroundworkDecideProposalResult,
  GroundworkCreateProposalResult,
  GroundworkListProposalsResult,
  GroundworkNewProposal,
  GroundworkProposal,
  GroundworkProposalPayload,
  GroundworkProposals,
} from "./proposal-types";
import { PROPOSAL_REASON_MAX_LENGTH } from "./proposal-types";
import {
  validateNewSchedule,
  validateScheduleUpdate,
} from "./schedule-validation";
import type {
  GroundworkNewSchedule,
  GroundworkScheduleUpdate,
  GroundworkScheduleWeekday,
  GroundworkSchedules,
} from "./schedule-types";
import { signedOut } from "./supabase-client";
import type {
  GroundworkProposalPayloadJson,
  SupabaseDataClient,
  SupabaseProposalInsert,
  SupabaseProposalRow,
} from "./supabase-client";
import { newScheduleId } from "./supabase-rows";
import { normalizeIdentity } from "./task-validation";
import type { GroundworkConnectivity, GroundworkUser } from "./types";
import { DEFAULT_VILLAGE_KEY } from "./types";

export interface SupabaseProposalsDeps {
  client: SupabaseDataClient;
  connectivity: GroundworkConnectivity;
  currentUser(): Promise<GroundworkUser | null>;
  /**
   * Approval applies through the SAME schedule seam methods F-062 shipped
   * (spec deliverable 2 — no side door): this is the data layer's schedules
   * slice. Change proposals read their target's current season window
   * through getSchedule (retired targets included, §7.17).
   */
  schedules: Pick<
    GroundworkSchedules,
    "createSchedule" | "updateSchedule" | "getSchedule"
  >;
}

const PROPOSAL_MESSAGES = {
  offlineRead: "Proposals are unavailable offline",
  offlineWrite: "Proposals are managed online; reconnect to continue",
  notFound: "No proposal found for this id",
  notFoundSchedule: "No schedule found for this id",
  notDecider: "Only the property manager can decide proposals",
  alreadyDecided: "The proposal was already decided",
  scheduleCheck: "Could not verify the proposal's schedule",
  reasonRequired: "Give a reason for the rejection",
  reasonTooLong: `Keep the reason within ${PROPOSAL_REASON_MAX_LENGTH} characters`,
  targetRequired: "A change proposal names the schedule it changes",
  targetNotAllowed: "A new-schedule proposal does not take a target",
} as const;

function isProposalKind(value: string): value is "new" | "change" {
  return value === "new" || value === "change";
}

/**
 * The untrusted jsonb payload rebuilt into the seam's shape: only known
 * fields carry across (the scheduleUpdateToRow F-062 precedent — unknown
 * fields would round-trip into the type unchecked).
 */
function payloadFromRow(
  payload: GroundworkProposalPayloadJson,
): GroundworkProposalPayload {
  const rebuilt: GroundworkScheduleUpdate = {};
  if (typeof payload.title === "string") rebuilt.title = payload.title;
  if (Array.isArray(payload.specialtyTags)) {
    rebuilt.specialtyTags = payload.specialtyTags.filter(
      (tag) => typeof tag === "string",
    );
  }
  if (typeof payload.seasonStart === "string") {
    rebuilt.seasonStart = payload.seasonStart;
  }
  if (typeof payload.seasonEnd === "string") {
    rebuilt.seasonEnd = payload.seasonEnd;
  }
  if (typeof payload.intervalWeeks === "number") {
    rebuilt.intervalWeeks = payload.intervalWeeks;
  }
  if (Array.isArray(payload.weekdays)) {
    rebuilt.weekdays = payload.weekdays.filter(
      (day): day is GroundworkScheduleWeekday =>
        Number.isInteger(day) && day >= 1 && day <= 7,
    );
  }
  if (payload.team === null) {
    rebuilt.team = null;
  } else if (payload.team === "gardening" || payload.team === "lawn") {
    rebuilt.team = payload.team;
  }
  if (payload.zoneId === null) {
    rebuilt.zoneId = null;
  } else if (typeof payload.zoneId === "string" && payload.zoneId.length > 0) {
    rebuilt.zoneId = payload.zoneId;
  }
  return rebuilt;
}

/**
 * Payload validation at proposal time AND again at approval (fail-safe —
 * the stored jsonb is re-validated before it reaches the schedule seam): a
 * `new` proposal carries a full schedule definition, a `change` proposal a
 * partial update validated against the target's current season window.
 */
async function validateProposalPayload(
  schedules: SupabaseProposalsDeps["schedules"],
  input: GroundworkNewProposal,
): Promise<
  { ok: true; value: GroundworkProposalPayload } | { ok: false; message: string }
> {
  if (input.kind === "new") {
    if (input.targetScheduleId !== undefined) {
      return { ok: false, message: PROPOSAL_MESSAGES.targetNotAllowed };
    }
    const validated = validateNewSchedule(
      input.payload as GroundworkNewSchedule,
    );
    return validated.ok
      ? { ok: true, value: validated.value }
      : { ok: false, message: validated.message };
  }
  if (
    input.targetScheduleId === undefined ||
    input.targetScheduleId.trim().length === 0
  ) {
    return { ok: false, message: PROPOSAL_MESSAGES.targetRequired };
  }
  const target = await schedules.getSchedule(input.targetScheduleId.trim());
  if (!target.ok) {
    return {
      ok: false,
      message: target.reason === "not-found"
        ? PROPOSAL_MESSAGES.notFoundSchedule
        : target.message,
    };
  }
  const validated = validateScheduleUpdate(
    input.payload as GroundworkScheduleUpdate,
    {
      seasonStart: target.schedule.seasonStart,
      seasonEnd: target.schedule.seasonEnd,
    },
  );
  return validated.ok
    ? { ok: true, value: validated.value }
    : { ok: false, message: validated.message };
}

/**
 * §8/M6 member proposals on the Supabase provider (F-064): any signed-in
 * staff member proposes (§7.2), the PM decides (fail-closed at the seam),
 * members see their own + pending proposals while the PM sees all,
 * decisions are audited and nothing is deleted (§7.17 correct-forward —
 * no delete policy, migration 0008). Proposals stay ONLINE-managed (the
 * F-045 zones precedent: §7.9 enumerates the offline ops and proposals are
 * not one of them) — offline attempts are refused up front with a clear
 * message instead of queueing a doomed request; nothing rides the outbox.
 */
export function createSupabaseProposals(
  deps: SupabaseProposalsDeps,
): GroundworkProposals {
  const { client, connectivity, currentUser, schedules } = deps;

  const notDecider = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const offline = (message: string) =>
    ({ ok: false, reason: "unavailable", message }) as const;

  function rowToProposal(row: SupabaseProposalRow): GroundworkProposal {
    const kind =
      row.kind !== null && isProposalKind(row.kind) ? row.kind : "new";
    const status =
      row.status === "approved" || row.status === "rejected"
        ? row.status
        : "pending";
    const proposal: GroundworkProposal = {
      id: row.id,
      villageKey: row.village_key,
      proposer: row.proposer ?? "",
      kind,
      ...(kind === "change" &&
      row.target_schedule_id !== null &&
      row.target_schedule_id !== undefined
        ? { targetScheduleId: row.target_schedule_id }
        : {}),
      payload: payloadFromRow(row.payload),
      status,
      ...(row.decision_by !== null && row.decision_by !== undefined
        ? { decisionBy: row.decision_by }
        : {}),
      ...(row.decision_at !== null && row.decision_at !== undefined
        ? { decisionAt: row.decision_at }
        : {}),
      ...(row.decision_reason !== null && row.decision_reason !== undefined
        ? { decisionReason: row.decision_reason }
        : {}),
      createdAt: row.created_at ?? "",
    };
    return proposal;
  }

  async function readProposalRow(
    id: string,
  ): Promise<SupabaseProposalRow | null> {
    const { data, error } = await client
      .from("proposals")
      .select()
      .eq("id", id.trim())
      .eq("village_key", DEFAULT_VILLAGE_KEY);
    if (error !== null) {
      throw new Error(`Could not read the proposal: ${error.message}`);
    }
    return (data ?? [])[0] ?? null;
  }

  /**
   * The decision write carries a `status = "pending"` predicate: it matches
   * only a still-pending row, so the write itself holds the one-decision
   * invariant — the pending check above reads the row, this predicate
   * decides at write time (the tester's concurrent-approvers finding). The
   * read-back confirms the write won: a row still pending (or decided
   * differently) means the predicate matched nothing and the refusal keeps
   * the first decision's audit intact.
   */
  async function recordDecision(
    id: string,
    decision: {
      status: "approved" | "rejected";
      decision_by: string;
      decision_at: string;
      decision_reason: string | null;
    },
  ): Promise<
    | { ok: true; row: SupabaseProposalRow }
    | {
        ok: false;
        reason: "unavailable" | "not-found" | "invalid-input";
        message: string;
      }
  > {
    const { error } = await client
      .from("proposals")
      .update(decision)
      .eq("id", id)
      .eq("village_key", DEFAULT_VILLAGE_KEY)
      .eq("status", "pending");
    if (error !== null) {
      return offline(`Could not record the decision: ${error.message}`);
    }
    let after: SupabaseProposalRow | null;
    try {
      after = await readProposalRow(id);
    } catch (readError) {
      return offline(
        readError instanceof Error
          ? readError.message
          : "Could not load the proposal",
      );
    }
    if (after === null) {
      return {
        ok: false,
        reason: "not-found",
        message: PROPOSAL_MESSAGES.notFound,
      };
    }
    if (after.status !== decision.status) {
      return {
        ok: false,
        reason: "invalid-input",
        message: PROPOSAL_MESSAGES.alreadyDecided,
      };
    }
    return { ok: true, row: after };
  }

  return {
    /** Any signed-in staff member may propose (§7.2 — gardening/lawn/PM). */
    async createProposal(
      input,
    ): Promise<GroundworkCreateProposalResult> {
      const user = await currentUser();
      if (user === null) {
        return signedOut("Sign in to propose schedule changes");
      }
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineWrite);
      if (!isProposalKind(input.kind)) {
        return {
          ok: false,
          reason: "invalid-input",
          message: "Choose new or change",
        };
      }
      const validated = await validateProposalPayload(schedules, input);
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      const row: SupabaseProposalInsert = {
        id: newScheduleId(),
        village_key: DEFAULT_VILLAGE_KEY,
        proposer: normalizeIdentity(user.email),
        kind: input.kind,
        target_schedule_id:
          input.kind === "change" ? input.targetScheduleId?.trim() ?? null : null,
        payload: validated.value as GroundworkProposalPayloadJson,
        status: "pending",
        decision_by: null,
        decision_at: null,
        decision_reason: null,
        created_at: new Date().toISOString(),
      };
      const { error } = await client.from("proposals").insert(row);
      if (error !== null) {
        return offline(`Could not save the proposal: ${error.message}`);
      }
      return { ok: true, proposal: rowToProposal(row) };
    },

    /** Members see their own + pending; the PM sees all (deliverable 2). */
    async listProposals(): Promise<GroundworkListProposalsResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to see proposals");
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineRead);
      const { data, error } = await client
        .from("proposals")
        .select()
        .eq("village_key", DEFAULT_VILLAGE_KEY)
        .order("created_at", { ascending: true });
      if (error !== null) {
        return offline(`Could not load proposals: ${error.message}`);
      }
      const isPM = user.role === "property-manager";
      const identity = normalizeIdentity(user.email);
      // The seam filters (deliverable 2); RLS stays membership-only — the
      // 0004 permission-rules-at-the-seam precedent.
      const visible = (data ?? [])
        .map(rowToProposal)
        .filter(
          (proposal) =>
            isPM ||
            proposal.proposer === identity ||
            proposal.status === "pending",
        );
      return { ok: true, proposals: visible };
    },

    /** PM-only, fail-closed: applies the payload through the schedule seam. */
    async approveProposal(id): Promise<GroundworkDecideProposalResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to decide proposals");
      if (user.role !== "property-manager") {
        return notDecider(PROPOSAL_MESSAGES.notDecider);
      }
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineWrite);
      let row: SupabaseProposalRow | null;
      try {
        row = await readProposalRow(id);
      } catch (error) {
        return offline(
          error instanceof Error
            ? error.message
            : "Could not load the proposal",
        );
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: PROPOSAL_MESSAGES.notFound,
        };
      }
      const proposal = rowToProposal(row);
      // Transition coverage (deliverable 4): pending → approved is the
      // only approved transition; a decided proposal is never re-decided.
      if (proposal.status !== "pending") {
        return {
          ok: false,
          reason: "invalid-input",
          message: PROPOSAL_MESSAGES.alreadyDecided,
        };
      }
      // The stored payload is re-validated before it reaches the schedule
      // seam (fail-safe; the seam re-validates again regardless).
      const validated = await validateProposalPayload(schedules, {
        kind: proposal.kind,
        targetScheduleId: proposal.targetScheduleId,
        payload: proposal.payload,
      });
      if (!validated.ok) {
        return { ok: false, reason: "invalid-input", message: validated.message };
      }
      let applied;
      if (proposal.kind === "new") {
        // Idempotence key (the tester's apply-then-record finding): the
        // schedule write lands BEFORE the decision record, so a failure in
        // that window leaves the proposal pending while a schedule stamped
        // with this proposalId already exists. Re-approving must never
        // duplicate it — the stamped schedule IS the earlier application,
        // refetched through the seam instead of a second create.
        const prior = await client
          .from("schedules")
          .select()
          .eq("origin_proposal_id", proposal.id);
        if (prior.error !== null) {
          return offline(
            `${PROPOSAL_MESSAGES.scheduleCheck}: ${prior.error.message}`,
          );
        }
        const existing = (prior.data ?? [])[0];
        applied =
          existing !== undefined
            ? await schedules.getSchedule(existing.id)
            : await schedules.createSchedule(
                validated.value as GroundworkNewSchedule,
                { proposalId: proposal.id },
              );
      } else {
        // A change re-applies the same payload to the same target — the
        // write converges, so there is no duplicate entity to guard.
        applied = await schedules.updateSchedule(
          proposal.targetScheduleId ?? "",
          validated.value as GroundworkScheduleUpdate,
          { proposalId: proposal.id },
        );
      }
      if (!applied.ok) {
        // The payload failed to apply: the proposal stays pending, no
        // decision is recorded, the PM sees the schedule seam's refusal.
        return { ok: false, reason: applied.reason, message: applied.message };
      }
      const decision = {
        status: "approved" as const,
        decision_by: normalizeIdentity(user.email),
        decision_at: new Date().toISOString(),
        decision_reason: null,
      };
      const decided = await recordDecision(row.id, decision);
      if (!decided.ok) return decided;
      return {
        ok: true,
        proposal: rowToProposal(decided.row),
        schedule: applied.schedule,
      };
    },

    /** PM-only, fail-closed: records the decision + reason (never deletes). */
    async rejectProposal(
      id,
      reason,
    ): Promise<GroundworkDecideProposalResult> {
      const user = await currentUser();
      if (user === null) return signedOut("Sign in to decide proposals");
      if (user.role !== "property-manager") {
        return notDecider(PROPOSAL_MESSAGES.notDecider);
      }
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineWrite);
      const trimmed = reason.trim();
      if (trimmed.length === 0) {
        return {
          ok: false,
          reason: "invalid-input",
          message: PROPOSAL_MESSAGES.reasonRequired,
        };
      }
      if (trimmed.length > PROPOSAL_REASON_MAX_LENGTH) {
        return {
          ok: false,
          reason: "invalid-input",
          message: PROPOSAL_MESSAGES.reasonTooLong,
        };
      }
      let row: SupabaseProposalRow | null;
      try {
        row = await readProposalRow(id);
      } catch (error) {
        return offline(
          error instanceof Error
            ? error.message
            : "Could not load the proposal",
        );
      }
      if (row === null) {
        return {
          ok: false,
          reason: "not-found",
          message: PROPOSAL_MESSAGES.notFound,
        };
      }
      const proposal = rowToProposal(row);
      // Transition coverage (deliverable 4): pending → rejected is the
      // only rejected transition; a decided proposal is never re-decided.
      if (proposal.status !== "pending") {
        return {
          ok: false,
          reason: "invalid-input",
          message: PROPOSAL_MESSAGES.alreadyDecided,
        };
      }
      // §7.17 correct-forward: the rejection records who/when/why and the
      // proposal stays visible — nothing is deleted.
      const decision = {
        status: "rejected" as const,
        decision_by: normalizeIdentity(user.email),
        decision_at: new Date().toISOString(),
        decision_reason: trimmed,
      };
      const decided = await recordDecision(row.id, decision);
      if (!decided.ok) return decided;
      return { ok: true, proposal: rowToProposal(decided.row) };
    },
  };
}
