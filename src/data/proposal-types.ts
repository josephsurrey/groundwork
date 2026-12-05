/**
 * §8/M6 member-proposal types (F-064) — split into their own module (the
 * 700-line module budget, F-041) following the schedule-types.ts (F-062)
 * precedent, and re-exported through the public barrel (src/data/index.ts)
 * like the schedule types are.
 */

import type {
  GroundworkNewSchedule,
  GroundworkSchedule,
  GroundworkScheduleUpdate,
} from "./schedule-types";

/**
 * A proposal's decision status. `pending` until the PM decides; decided
 * proposals are never deleted or re-decided (§7.17 correct-forward) —
 * rejected proposals stay visible so the team sees what was asked and why
 * it was declined.
 */
export type GroundworkProposalStatus = "pending" | "approved" | "rejected";

/** `new` proposes a fresh schedule; `change` proposes edits to an existing one. */
export type GroundworkProposalKind = "new" | "change";

/**
 * The proposed schedule fields: a full schedule definition for `new`
 * (GroundworkNewSchedule) or a partial correction for `change`
 * (GroundworkScheduleUpdate) — which one the payload carries is
 * discriminated by the proposal's `kind` at the seam.
 */
export type GroundworkProposalPayload =
  | GroundworkNewSchedule
  | GroundworkScheduleUpdate;

/**
 * A member's schedule proposal (F-064, design doc §8 M6 "PM approval flow
 * for member proposals"): members (§7.2 gardening/lawn) do not write
 * schedules directly (PM-gated, the zones precedent); they propose, and the
 * PM approves or rejects. Every decision is audited (decisionBy/At/reason)
 * and nothing is deleted (§7.17) — decided rows stay listed. Village-scoped
 * (§7.15). Online-managed (the F-045 zones precedent, §7.9): offline
 * attempts refuse up front with reason "unavailable" and nothing rides the
 * outbox.
 */
export interface GroundworkProposal {
  id: string;
  villageKey: string;
  /** The proposing member's account email (§7.2 — any signed-in staff). */
  proposer: string;
  kind: GroundworkProposalKind;
  /** The schedule a `change` proposes edits to; absent for `new`. */
  targetScheduleId?: string;
  /** The proposed schedule fields (see GroundworkProposalPayload). */
  payload: GroundworkProposalPayload;
  status: GroundworkProposalStatus;
  /** The deciding PM's email; absent while pending (the audit trail). */
  decisionBy?: string;
  /** ISO timestamp of the decision; absent while pending. */
  decisionAt?: string;
  /** The PM's recorded rejection reason; absent for pending/approved. */
  decisionReason?: string;
  /** ISO timestamp of submission. */
  createdAt: string;
}

/** Input for createProposal (F-064): kind + target + the schedule fields. */
export interface GroundworkNewProposal {
  kind: GroundworkProposalKind;
  /** Required for `kind: "change"`; refused (invalid-input) when present for `new`. */
  targetScheduleId?: string;
  payload: GroundworkProposalPayload;
}

/** Members see their own proposals plus every pending one; the PM sees all. */
export type GroundworkListProposalsResult =
  | { ok: true; proposals: GroundworkProposal[] }
  | { ok: false; reason: "unauthorized" | "unavailable"; message: string };

export type GroundworkCreateProposalResult =
  | { ok: true; proposal: GroundworkProposal }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "invalid-input" | "unavailable";
      message: string;
    };

/**
 * A PM decision (F-064). Approval carries the schedule the payload was
 * applied to — created or updated through the SAME F-062 schedule seam
 * methods with the proposalId recorded in its audit provenance; rejection
 * carries only the decided proposal (reason recorded, schedule untouched).
 */
export type GroundworkDecideProposalResult =
  | {
      ok: true;
      proposal: GroundworkProposal;
      /** The applied schedule (approval only); absent for rejection. */
      schedule?: GroundworkSchedule;
    }
  | {
      ok: false;
      reason: "unauthorized" | "not-found" | "invalid-input" | "unavailable";
      message: string;
    };

/**
 * §8/M6 proposals on the data seam (F-064): members propose, the PM
 * decides. Online-managed (the F-045 zones precedent — §7.9 enumerates the
 * offline ops and proposals are not one of them): offline attempts are
 * refused up front with reason "unavailable", and nothing proposal-related
 * rides the outbox. Approval applies through the SAME schedule seam methods
 * F-062 shipped (no side door).
 */
export interface GroundworkProposals {
  /** Any signed-in staff member may propose (§7.2 — gardening/lawn/PM). */
  createProposal(
    input: GroundworkNewProposal,
  ): Promise<GroundworkCreateProposalResult>;
  /** Members see their own + pending; the PM sees all (deliverable 2). */
  listProposals(): Promise<GroundworkListProposalsResult>;
  /** PM-only, fail-closed: applies the payload through the schedule seam. */
  approveProposal(id: string): Promise<GroundworkDecideProposalResult>;
  /** PM-only, fail-closed: records the decision + reason (never deletes). */
  rejectProposal(id: string, reason: string): Promise<GroundworkDecideProposalResult>;
}

/** The bound on a rejection's recorded reason (the task note precedent). */
export const PROPOSAL_REASON_MAX_LENGTH = 500;
