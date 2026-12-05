import {
  PROPOSAL_REASON_MAX_LENGTH,
} from "./proposal-types";
import type {
  GroundworkDecideProposalResult,
  GroundworkCreateProposalResult,
  GroundworkListProposalsResult,
  GroundworkNewProposal,
  GroundworkProposal,
  GroundworkProposalPayload,
  GroundworkProposals,
} from "./proposal-types";
import {
  validateNewSchedule,
  validateScheduleUpdate,
} from "./schedule-validation";
import type {
  GroundworkNewSchedule,
  GroundworkScheduleUpdate,
  GroundworkSchedules,
} from "./schedule-types";
import { normalizeIdentity } from "./task-validation";
import { DEFAULT_VILLAGE_KEY } from "./types";
import type { GroundworkConnectivity, GroundworkUser } from "./types";

export interface StubProposalsDeps {
  /** The signed-in caller, for attribution and role gating (F-003). */
  currentUser(): GroundworkUser | null;
  /** The stub's injectable clock (same `now` the rest of the stub uses). */
  now(): string;
  /**
   * Proposals stay online-managed (the F-045 zones precedent, spec AC 4):
   * the stub's injectable connectivity gates the surface with the same
   * deterministic `unavailable` refusals the Supabase adapter returns.
   */
  connectivity: GroundworkConnectivity;
  /**
   * Approval applies through the SAME schedule seam methods F-062 shipped
   * (spec deliverable 2 — no side door): this is the data layer's schedules
   * slice, not a re-implementation.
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
  reasonRequired: "Give a reason for the rejection",
  reasonTooLong: `Keep the reason within ${PROPOSAL_REASON_MAX_LENGTH} characters`,
  targetRequired: "A change proposal names the schedule it changes",
  targetNotAllowed: "A new-schedule proposal does not take a target",
} as const;

/**
 * §8/M6 member proposals on the stub provider (F-064): deterministic
 * in-memory state with the exact contract the Supabase adapter implements
 * — any signed-in staff member proposes (§7.2), the PM decides
 * (fail-closed), members see their own + pending proposals while the PM
 * sees all, decisions are audited (decisionBy/At/reason) and nothing is
 * deleted (§7.17 correct-forward — rejected proposals stay listed), and
 * the whole surface is online-managed (spec AC 4 `unavailable` refusals).
 */
export function createStubProposals(deps: StubProposalsDeps): GroundworkProposals {
  const { currentUser, now, connectivity, schedules } = deps;

  /** In-memory proposal records (F-064), insertion-ordered; ids minted here. */
  const proposals: GroundworkProposal[] = [];
  let proposalSequence = 0;

  const signedOut = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const notDecider = (message: string) =>
    ({ ok: false, reason: "unauthorized", message }) as const;

  const invalid = (message: string) =>
    ({ ok: false, reason: "invalid-input", message }) as const;

  const offline = (message: string) =>
    ({ ok: false, reason: "unavailable", message }) as const;

  /** Fresh copies of proposal records: callers never hold the shared state. */
  function copyProposal(proposal: GroundworkProposal): GroundworkProposal {
    return { ...proposal };
  }

  /** Village-scoped proposal lookup by id (§7.15). */
  function findProposal(id: string): GroundworkProposal | undefined {
    const normalized = id.trim();
    return proposals.find(
      (proposal) =>
        proposal.id === normalized &&
        proposal.villageKey === DEFAULT_VILLAGE_KEY,
    );
  }

  /**
   * Payload validation at proposal time (spec deliverable 4's shape pins;
   * approval re-validates through the schedule seam regardless): a `new`
   * proposal carries a full schedule definition, a `change` proposal a
   * partial update validated against the target's current season window.
   */
  async function validatePayload(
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
    if (input.targetScheduleId === undefined || input.targetScheduleId.trim().length === 0) {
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

  return {
    async createProposal(
      input,
    ): Promise<GroundworkCreateProposalResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to propose schedule changes");
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineWrite);
      if (input.kind !== "new" && input.kind !== "change") {
        return invalid("Choose new or change");
      }
      const validated = await validatePayload(input);
      if (!validated.ok) return invalid(validated.message);
      proposalSequence += 1;
      const proposal: GroundworkProposal = {
        id: `proposal-${String(proposalSequence).padStart(4, "0")}`,
        villageKey: DEFAULT_VILLAGE_KEY,
        proposer: normalizeIdentity(user.email),
        kind: input.kind,
        ...(input.kind === "change"
          ? { targetScheduleId: input.targetScheduleId?.trim() }
          : {}),
        payload: validated.value,
        status: "pending",
        createdAt: now(),
      };
      proposals.push(proposal);
      return { ok: true, proposal: copyProposal(proposal) };
    },

    async listProposals(): Promise<GroundworkListProposalsResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to see proposals");
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineRead);
      const isPM = user.role === "property-manager";
      const visible = proposals
        .filter(
          (proposal) =>
            proposal.villageKey === DEFAULT_VILLAGE_KEY &&
            // Deliverable 2: members see their own + pending; the PM sees
            // all (the seam filters, RLS stays membership-only — the 0004
            // permission-rules-at-the-seam precedent).
            (isPM ||
              proposal.proposer === normalizeIdentity(user.email) ||
              proposal.status === "pending"),
        )
        .map(copyProposal);
      return { ok: true, proposals: visible };
    },

    async approveProposal(id): Promise<GroundworkDecideProposalResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to decide proposals");
      if (user.role !== "property-manager") {
        return notDecider(PROPOSAL_MESSAGES.notDecider);
      }
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineWrite);
      const proposal = findProposal(id);
      if (proposal === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: PROPOSAL_MESSAGES.notFound,
        };
      }
      // Transition coverage (deliverable 4): pending → approved is the only
      // approved transition; a decided proposal is never re-decided.
      if (proposal.status !== "pending") {
        return invalid(PROPOSAL_MESSAGES.alreadyDecided);
      }
      const proposalId = proposal.id;
      const applied =
        proposal.kind === "new"
          ? await schedules.createSchedule(
              proposal.payload as GroundworkNewSchedule,
              { proposalId },
            )
          : await schedules.updateSchedule(
              // Create-time validation pinned the target's existence; a
              // target retired between propose and approve still resolves
              // (getSchedule includes retired rows) and updates.
              proposal.targetScheduleId ?? "",
              proposal.payload as GroundworkScheduleUpdate,
              { proposalId },
            );
      if (!applied.ok) {
        // The payload failed to apply: the proposal stays pending, no
        // decision is recorded, the PM sees the schedule seam's refusal.
        return { ok: false, reason: applied.reason, message: applied.message };
      }
      proposal.status = "approved";
      proposal.decisionBy = normalizeIdentity(user.email);
      proposal.decisionAt = now();
      delete proposal.decisionReason;
      return {
        ok: true,
        proposal: copyProposal(proposal),
        schedule: applied.schedule,
      };
    },

    async rejectProposal(
      id,
      reason,
    ): Promise<GroundworkDecideProposalResult> {
      const user = currentUser();
      if (user === null) return signedOut("Sign in to decide proposals");
      if (user.role !== "property-manager") {
        return notDecider(PROPOSAL_MESSAGES.notDecider);
      }
      if (!connectivity.online) return offline(PROPOSAL_MESSAGES.offlineWrite);
      const trimmed = typeof reason === "string" ? reason.trim() : "";
      if (trimmed.length === 0) return invalid(PROPOSAL_MESSAGES.reasonRequired);
      if (trimmed.length > PROPOSAL_REASON_MAX_LENGTH) {
        return invalid(PROPOSAL_MESSAGES.reasonTooLong);
      }
      const proposal = findProposal(id);
      if (proposal === undefined) {
        return {
          ok: false,
          reason: "not-found",
          message: PROPOSAL_MESSAGES.notFound,
        };
      }
      // Transition coverage (deliverable 4): pending → rejected is the only
      // rejected transition; a decided proposal is never re-decided.
      if (proposal.status !== "pending") {
        return invalid(PROPOSAL_MESSAGES.alreadyDecided);
      }
      // §7.17 correct-forward: the rejection records who/when/why and the
      // proposal stays visible — nothing is deleted.
      proposal.status = "rejected";
      proposal.decisionBy = normalizeIdentity(user.email);
      proposal.decisionAt = now();
      proposal.decisionReason = trimmed;
      return { ok: true, proposal: copyProposal(proposal) };
    },
  };
}
