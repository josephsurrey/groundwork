// @vitest-environment jsdom
// Schedules screen tests (F-063): PM-gated schedule management plus the
// generated-tasks-ahead view. These run against the REAL stub provider
// (createStubData — the BoardScreen.test.tsx pattern), so the screen is
// exercised against the same seam contract F-062 pinned — no
// re-implemented schedules logic here. Assertions are on DOM text,
// testids, and a11y associations only (the text-only working agreement).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import SchedulesScreen from "./SchedulesScreen";
import { createManualConnectivity } from "./data/offline";
import { createStubData, STUB_FIXTURE_PASSWORD } from "./data/stub";
import type { GroundworkSession } from "./data/types";

afterEach(() => {
  cleanup();
  if (typeof localStorage !== "undefined") localStorage.clear();
});

type Stub = ReturnType<typeof createStubData>;

/** Signs the stub in as a fixture user and returns that session. */
async function makeSession(
  stub: Stub,
  email: string,
): Promise<GroundworkSession> {
  const result = await stub.auth.signIn(email, STUB_FIXTURE_PASSWORD);
  if (!result.ok) throw new Error(`stub sign-in failed for ${email}`);
  return result.session;
}

/** The fixed "today" the ahead view's horizon anchors to in these tests. */
const TODAY = "2026-12-05";

/** The weekly Monday schedule the suites share (season covers the horizon). */
const WEEKLY_SCHEDULE = {
  title: "Rose bed watering",
  team: "gardening" as const,
  seasonStart: "2026-12-01",
  seasonEnd: "2027-06-30",
  intervalWeeks: 1,
  weekdays: [1 as const],
};

/** Seeds one weekly schedule and its horizon instances through the real seam. */
async function seedWeeklySchedule(stub: Stub): Promise<string> {
  const created = await stub.schedules.createSchedule(WEEKLY_SCHEDULE);
  if (!created.ok) throw new Error(`stub schedule creation failed: ${created.message}`);
  const run = await stub.schedules.runScheduleGeneration({
    scheduleId: created.schedule.id,
    fromDate: TODAY,
    toDate: "2027-01-01",
    runId: "seed-run",
  });
  if (!run.ok) throw new Error(`stub generation failed: ${run.message}`);
  return created.schedule.id;
}

/** Fills the create form and submits. */
async function fillAndSubmitWeeklyForm() {
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: WEEKLY_SCHEDULE.title },
  });
  fireEvent.change(screen.getByLabelText("Team"), {
    target: { value: WEEKLY_SCHEDULE.team },
  });
  fireEvent.change(screen.getByLabelText("Season start"), {
    target: { value: WEEKLY_SCHEDULE.seasonStart },
  });
  fireEvent.change(screen.getByLabelText("Season end"), {
    target: { value: WEEKLY_SCHEDULE.seasonEnd },
  });
  fireEvent.change(screen.getByLabelText("Every N weeks"), {
    target: { value: String(WEEKLY_SCHEDULE.intervalWeeks) },
  });
  fireEvent.click(screen.getByTestId("schedule-weekday-1"));
  fireEvent.click(screen.getByTestId("schedule-save"));
}

describe("schedules screen (F-063)", () => {
  it("lets the PM create a weekly schedule through the form, generate its instances, and see them in the ahead view (AC 1)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );

    fireEvent.click(await screen.findByTestId("schedule-new"));
    await fillAndSubmitWeeklyForm();

    expect(
      (await screen.findByTestId("schedules-confirmation")).textContent,
    ).toBe("Schedule created");
    const row = await screen.findByTestId("schedule-row-schedule-0001");
    expect(
      within(row).getByTestId("schedule-row-schedule-0001-status").textContent,
    ).toBe("Active");
    expect(
      within(row).getByTestId("schedule-row-schedule-0001-recurrence")
        .textContent,
    ).toBe("Every week on Mon");
    expect(
      within(row).getByTestId("schedule-row-schedule-0001-season").textContent,
    ).toBe("Season: 2026-12-01 to 2027-06-30");

    // Generate now (deliverable 4): the horizon's Monday occurrences
    // materialize and the confirmation counts them.
    fireEvent.click(screen.getByTestId("schedule-generate-schedule-0001"));
    await waitFor(() =>
      expect(screen.getByTestId("schedules-confirmation").textContent).toBe(
        "Generated 4 tasks",
      ),
    );

    // The ahead view (deliverable 2): one instance per Monday in the
    // 4-week horizon, grouped by week, each linking into the task detail.
    for (const monday of ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]) {
      const week = await screen.findByTestId(`ahead-week-${monday}`);
      expect(
        within(week).getByTestId("ahead-task-date").textContent,
      ).toBe(monday);
      const link = within(week).getByTestId("ahead-task-link");
      expect(link.getAttribute("href")).toMatch(/^#\/task\//);
      expect(link.textContent).toBe(WEEKLY_SCHEDULE.title);
    }
    // The horizon line states the planner default (flagged for PM
    // ratification at the M6 stage review).
    expect(screen.getByTestId("ahead-horizon").textContent).toBe(
      "Next 4 weeks: 2026-12-05 to 2027-01-01",
    );
  });

  it("renders schedule data and the ahead view read-only for gardening and lawn roles (AC 1)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    const scheduleId = await seedWeeklySchedule(stub);

    for (const email of ["gardener@groundwork.test", "lawn@groundwork.test"]) {
      cleanup();
      const session = await makeSession(stub, email);
      render(
        <SchedulesScreen
          session={session}
          schedules={stub.schedules}
          tasks={stub.tasks}
          today={TODAY}
        />,
      );
      // The row renders read-only (fail-closed: no edit controls anywhere
      // in the DOM — the M3/M5 gating pattern).
      const row = await screen.findByTestId(`schedule-row-${scheduleId}`);
      expect(row.textContent).toContain(WEEKLY_SCHEDULE.title);
      expect(screen.queryByTestId("schedule-new")).toBeNull();
      expect(screen.queryByTestId("schedule-form")).toBeNull();
      expect(screen.queryByTestId(`schedule-row-${scheduleId}-controls`)).toBeNull();
      // The ahead view stays visible to every signed-in role.
      expect(await screen.findByTestId("ahead-week-2026-12-07")).toBeDefined();
    }
  });

  it("surfaces seam refusals for non-PM write attempts — never a silent no-op (AC 2)", async () => {
    const stub = createStubData();
    await makeSession(stub, "pm@groundwork.test");
    const created = await stub.schedules.createSchedule(WEEKLY_SCHEDULE);
    if (!created.ok) throw new Error("stub schedule creation failed");

    const session = await makeSession(stub, "gardener@groundwork.test");
    await expect(stub.schedules.createSchedule(WEEKLY_SCHEDULE)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage schedules",
    });
    await expect(
      stub.schedules.updateSchedule(created.schedule.id, { title: "Hacked" }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage schedules",
    });
    await expect(stub.schedules.retireSchedule(created.schedule.id)).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage schedules",
    });
    await expect(
      stub.schedules.runScheduleGeneration({
        scheduleId: created.schedule.id,
        fromDate: TODAY,
        toDate: "2027-01-01",
      }),
    ).resolves.toEqual({
      ok: false,
      reason: "unauthorized",
      message: "Only the property manager can manage schedules",
    });
    // And the UI-side gate: a non-PM viewer gets no write controls at all.
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    expect(await screen.findByTestId(`schedule-row-${created.schedule.id}`)).toBeDefined();
    expect(screen.queryByTestId("schedule-new")).toBeNull();
  });

  it("retires a schedule (PM only) and keeps the row listed as Retired without a dead Generate control (deliverable 1)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    const scheduleId = await seedWeeklySchedule(stub);
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );

    await screen.findByTestId(`schedule-row-${scheduleId}`);
    fireEvent.click(screen.getByTestId(`schedule-retire-${scheduleId}`));
    await waitFor(() =>
      expect(screen.getByTestId("schedules-confirmation").textContent).toBe(
        "Rose bed watering retired",
      ),
    );
    const row = screen.getByTestId(`schedule-row-${scheduleId}`);
    expect(
      within(row).getByTestId(`schedule-row-${scheduleId}-status`).textContent,
    ).toBe("Retired");
    expect(screen.queryByTestId(`schedule-generate-${scheduleId}`)).toBeNull();
    expect(screen.queryByTestId(`schedule-retire-${scheduleId}`)).toBeNull();
  });

  it("refuses schedule edit and Generate now offline while the ahead view still renders (AC 4)", async () => {
    const connectivity = createManualConnectivity(true);
    const stub = createStubData({ connectivity });
    const session = await makeSession(stub, "pm@groundwork.test");
    const scheduleId = await seedWeeklySchedule(stub);
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    await screen.findByTestId(`schedule-row-${scheduleId}`);

    // Mid-session offline (the F-033 pattern): the loaded rows stay, the
    // writes refuse with the seam's deterministic `unavailable` text.
    connectivity.setOnline(false);

    fireEvent.click(screen.getByTestId(`schedule-edit-${scheduleId}`));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Renamed schedule" },
    });
    fireEvent.click(screen.getByTestId("schedule-save"));
    await waitFor(() =>
      expect(screen.getByTestId("schedules-action-error").textContent).toBe(
        "Schedules are managed online; reconnect to edit schedules",
      ),
    );

    fireEvent.click(screen.getByTestId(`schedule-generate-${scheduleId}`));
    await waitFor(() =>
      expect(screen.getByTestId("schedules-action-error").textContent).toBe(
        "Schedules are managed online; reconnect to run generation",
      ),
    );

    // The ahead view still renders the already-materialized tasks — they
    // are ordinary tasks, readable offline (deliverable 3).
    expect(screen.getByTestId("ahead-week-2026-12-07")).toBeDefined();
    expect(screen.getAllByTestId("ahead-task")).toHaveLength(4);
  });

  it("loads offline with the schedules refusal surfaced and the ahead view intact (AC 4)", async () => {
    const connectivity = createManualConnectivity(true);
    const stub = createStubData({ connectivity });
    const session = await makeSession(stub, "pm@groundwork.test");
    const scheduleId = await seedWeeklySchedule(stub);
    connectivity.setOnline(false);

    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    expect(
      (await screen.findByTestId("schedules-load-error")).textContent,
    ).toBe("Schedules are unavailable offline");
    expect(screen.queryByTestId(`schedule-row-${scheduleId}`)).toBeNull();
    // The materialized generated tasks still render.
    expect(await screen.findByTestId("ahead-week-2026-12-07")).toBeDefined();
    expect(screen.getAllByTestId("ahead-task")).toHaveLength(4);
  });

  it("re-clicking Generate now never duplicates instances (deliverable 4's deterministic run id)", async () => {
    // The build report pins `runId: auto-<scheduleId>` as the screen's
    // idempotence mechanism; this test pins the BEHAVIOR — a second Generate
    // now on the same horizon skips every already-materialized occurrence.
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    const created = await stub.schedules.createSchedule(WEEKLY_SCHEDULE);
    if (!created.ok) throw new Error("stub schedule creation failed");
    const scheduleId = created.schedule.id;
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    await screen.findByTestId(`schedule-row-${scheduleId}`);

    fireEvent.click(screen.getByTestId(`schedule-generate-${scheduleId}`));
    await waitFor(() =>
      expect(screen.getByTestId("schedules-confirmation").textContent).toBe(
        "Generated 4 tasks",
      ),
    );
    // The first run's instances are on screen (load settled) before the
    // re-click, so the busy gate cannot swallow the second attempt.
    await screen.findByTestId("ahead-week-2026-12-07");
    fireEvent.click(screen.getByTestId(`schedule-generate-${scheduleId}`));
    await waitFor(() =>
      expect(screen.getByTestId("schedules-confirmation").textContent).toBe(
        "Generated 0 tasks (4 already generated)",
      ),
    );
    expect(screen.getAllByTestId("ahead-task")).toHaveLength(4);
  });

  it("edits a schedule online: rename + untag map to the seam's null clear (§7.17 correct-forward)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    const scheduleId = await seedWeeklySchedule(stub);
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    await screen.findByTestId(`schedule-row-${scheduleId}`);

    fireEvent.click(screen.getByTestId(`schedule-edit-${scheduleId}`));
    // The edit form opens pre-filled from the stored schedule.
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe(
      "Rose bed watering",
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Rose bed feeding" },
    });
    // "" (Untagged) maps to the seam's explicit null clear — the
    // updateTaskTags convention the build report claims for edits.
    fireEvent.change(screen.getByLabelText("Team"), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByTestId("schedule-save"));

    expect(
      (await screen.findByTestId("schedules-confirmation")).textContent,
    ).toBe("Schedule updated");
    const row = screen.getByTestId(`schedule-row-${scheduleId}`);
    expect(
      within(row).getByTestId(`schedule-row-${scheduleId}-title`).textContent,
    ).toBe("Rose bed feeding");
    expect(
      within(row).getByTestId(`schedule-row-${scheduleId}-detail`).textContent,
    ).toContain("Team: untagged");
    // The seam holds the corrected record: team cleared, not "".
    const stored = await stub.schedules.getSchedule(scheduleId);
    expect(stored.ok && stored.schedule.team).toBeUndefined();
    // Already-materialized tasks keep the title they were generated with —
    // correct-forward happens through the M3 task surfaces, never
    // retroactively (the build report's flag 2 consequence).
    expect(
      within(screen.getByTestId("ahead-week-2026-12-07")).getByTestId(
        "ahead-task-link",
      ).textContent,
    ).toBe("Rose bed watering");
  });

  it("pins the schedules screen's 360px-safe CSS contract (AC 3; the live viewport check runs in the e2e harness: schedules-pm-gating)", () => {
    // cwd-relative like the file-text guards (jsdom's import.meta.url is
    // http-scheme, so new URL() cannot address the stylesheet here); CRLF
    // normalized so the assertions are line-ending agnostic.
    const css = readFileSync("src/styles.css", "utf8").replace(/\r\n/g, "\n");
    const block = css.slice(css.indexOf('[data-testid="schedules-screen"]'));
    expect(block.length).toBeGreaterThan(0);
    // Full-width stacking + the wrapping weekday row are the overflow
    // safety mechanism (the F-017 check's CSS-level contract).
    expect(block).toContain("flex-wrap");
    expect(block).toContain('[data-testid="schedules-screen"] input,');
    expect(block).toMatch(/\[data-testid="schedules-screen"\] select \{/);
  });
});

describe("schedules screen — member proposals (F-064)", () => {
  /** The first proposal row in the proposals list (li element). */
  async function firstProposalRow() {
    const list = await screen.findByTestId("proposal-list");
    const rows = within(list).getAllByRole("listitem");
    expect(rows.length).toBeGreaterThan(0);
    return rows[0]!;
  }

  it("a member proposes a change through the UI; it shows pending in the proposer's list and in the PM's list, and the PM's approval applies it (AC 1, AC 2)", async () => {
    const stub = createStubData();
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    // One schedule seeded as the PM through the real seam.
    const created = await stub.schedules.createSchedule(WEEKLY_SCHEDULE);
    if (!created.ok) throw new Error("stub schedule creation failed");
    const scheduleId = created.schedule.id;

    // The member proposes the change through the screen's affordance.
    const gardenerSession = await makeSession(stub, "gardener@groundwork.test");
    const member = render(
      <SchedulesScreen
        session={gardenerSession}
        schedules={stub.schedules}
        proposals={stub.proposals}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    fireEvent.click(
      await screen.findByTestId(`schedule-propose-change-${scheduleId}`),
    );
    // The proposal form is prefilled from the schedule's current fields.
    expect(
      (screen.getByTestId("proposal-title-input") as HTMLInputElement).value,
    ).toBe(WEEKLY_SCHEDULE.title);
    fireEvent.change(screen.getByLabelText("Every N weeks"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByTestId("proposal-save"));

    expect(
      (await screen.findByTestId("schedules-confirmation")).textContent,
    ).toBe("Change proposed");
    const ownRow = await firstProposalRow();
    // The proposer sees the proposal with status pending.
    expect(within(ownRow).getByTestId(/-summary$/).textContent).toBe(
      "Change — Rose bed watering — by gardener@groundwork.test",
    );
    expect(within(ownRow).getByTestId(/-status$/).textContent).toBe("Pending");
    // Members see no decision controls (PM-only, fail-closed).
    expect(within(ownRow).queryByRole("button", { name: "Approve" })).toBeNull();
    member.unmount();

    // The stub holds one session, so sign the PM back in before rendering
    // the PM's screen (the screen's session prop drives the gating UI; the
    // seam's currentUser drives the gating itself).
    await makeSession(stub, "pm@groundwork.test");

    // The PM sees the proposal in the pending list with the decision
    // controls, and approving it applies the change through the seam.
    render(
      <SchedulesScreen
        session={pmSession}
        schedules={stub.schedules}
        proposals={stub.proposals}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    const pmRow = await firstProposalRow();
    expect(within(pmRow).getByTestId(/-summary$/).textContent).toBe(
      "Change — Rose bed watering — by gardener@groundwork.test",
    );
    fireEvent.click(within(pmRow).getByRole("button", { name: "Approve" }));

    expect(
      (await screen.findByTestId("schedules-confirmation")).textContent,
    ).toBe("Proposal approved — Rose bed watering updated");
    // The proposal's decision is visible, and the schedule reflects the
    // applied change (the F-062 seam's truth after the refetch).
    const decided = await screen.findByTestId(/proposal-row-.*-status$/s);
    expect(decided.textContent).toContain("Approved");
    // The decisionAt audit field renders too (the rework's finding).
    expect(decided.textContent).toMatch(
      / — decided by pm@groundwork\.test at \d{4}-\d{2}-\d{2}T/,
    );
    const scheduleRow = await screen.findByTestId(`schedule-row-${scheduleId}`);
    expect(
      within(scheduleRow).getByTestId(`schedule-row-${scheduleId}-recurrence`)
        .textContent,
    ).toBe("Every 2 weeks on Mon");
  });

  it("the PM rejects with a reason; the proposal stays visible with the recorded reason (AC 2)", async () => {
    const stub = createStubData();
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    const created = await stub.schedules.createSchedule(WEEKLY_SCHEDULE);
    if (!created.ok) throw new Error("stub schedule creation failed");
    const proposed = await stub.proposals.createProposal({
      kind: "change",
      targetScheduleId: created.schedule.id,
      payload: { intervalWeeks: 3 },
    });
    if (!proposed.ok) throw new Error("stub proposal creation failed");
    // The gardener's seam sign-in replaced the PM's — sign the PM back in
    // before rendering the PM's screen (the seam's currentUser gates).
    await makeSession(stub, "pm@groundwork.test");

    render(
      <SchedulesScreen
        session={pmSession}
        schedules={stub.schedules}
        proposals={stub.proposals}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    const row = await firstProposalRow();
    // The Reject button is dead until a reason is typed (the audit trail
    // needs the why).
    const rejectButton = within(row).getByRole("button", { name: "Reject" });
    expect((rejectButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(
      within(row).getByLabelText("Rejection reason"),
      { target: { value: "Three weeks is too sparse" } },
    );
    fireEvent.click(rejectButton);
    expect(
      (await screen.findByTestId("schedules-confirmation")).textContent,
    ).toBe("Proposal rejected");
    const decided = await screen.findByTestId(/proposal-row-.*-status$/s);
    expect(decided.textContent).toContain("Rejected");
    expect(decided.textContent).toContain("Three weeks is too sparse");
  });

  // gv-tester adversarial additions (F-064) — the offline refusals through
  // the real screen (AC 4's UI half): the section fails independently of the
  // schedules list, and an offline submission's form is preserved.

  it("loads offline: the proposals refusal surfaces in its own section while the schedules list refuses too (AC 4, section independence)", async () => {
    const connectivity = createManualConnectivity(true);
    const stub = createStubData({ connectivity });
    const session = await makeSession(stub, "pm@groundwork.test");
    connectivity.setOnline(false);
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        proposals={stub.proposals}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    expect(
      (await screen.findByTestId("schedules-load-error")).textContent,
    ).toBe("Schedules are unavailable offline");
    // The proposals section carries its own refusal, not the schedules'.
    expect(
      (await screen.findByTestId("proposals-load-error")).textContent,
    ).toBe("Proposals are unavailable offline");
    // The section's affordance still renders (refusal, not a crash).
    expect(screen.queryByTestId("proposal-new")).not.toBeNull();
    // No proposals were returned, so the empty-list message must NOT show
    // (an empty list and a refused load are different states).
    expect(screen.queryByTestId("proposal-list-empty")).toBeNull();
  });

  it("an offline proposal submission refuses with the form preserved (AC 4 through the UI)", async () => {
    const connectivity = createManualConnectivity(true);
    const stub = createStubData({ connectivity });
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <SchedulesScreen
        session={session}
        schedules={stub.schedules}
        proposals={stub.proposals}
        tasks={stub.tasks}
        today={TODAY}
      />,
    );
    fireEvent.click(await screen.findByTestId("proposal-new"));
    fireEvent.change(screen.getByTestId("proposal-title-input"), {
      target: { value: "Hedge trimming offline" },
    });
    fireEvent.change(screen.getByTestId("proposal-season-start"), {
      target: { value: "2026-04-01" },
    });
    fireEvent.change(screen.getByTestId("proposal-season-end"), {
      target: { value: "2026-09-30" },
    });
    fireEvent.click(screen.getByTestId("proposal-weekday-3"));
    connectivity.setOnline(false);
    fireEvent.click(screen.getByTestId("proposal-save"));
    await waitFor(() =>
      expect(screen.getByTestId("schedules-action-error").textContent).toBe(
        "Proposals are managed online; reconnect to continue",
      ),
    );
    // The refused form stays open with the member's text — nothing lost.
    expect(screen.queryByTestId("proposal-form")).not.toBeNull();
    expect(
      (screen.getByTestId("proposal-title-input") as HTMLInputElement).value,
    ).toBe("Hedge trimming offline");
  });
});
