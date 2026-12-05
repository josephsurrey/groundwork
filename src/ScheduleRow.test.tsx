// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import ScheduleRow from "./ScheduleRow";
import type { GroundworkSchedule } from "./data/schedule-types";

afterEach(cleanup);

const SCHEDULE: GroundworkSchedule = {
  id: "schedule-1",
  villageKey: "default",
  title: "Rose bed watering",
  specialtyTags: ["roses"],
  seasonStart: "2026-03-02",
  seasonEnd: "2026-03-29",
  intervalWeeks: 2,
  weekdays: [1],
  createdBy: "pm@groundwork.test",
  createdAt: "2026-12-01T09:00:00.000Z",
  retired: false,
};

const noopHandlers = {
  busy: false,
  onEdit: () => {},
  onRetire: () => Promise.resolve(),
  onGenerate: () => Promise.resolve(),
  onProposeChange: () => {},
};

describe("ScheduleRow (F-064 rework: the member propose affordance's row gating)", () => {
  it("a retired row shows a member no propose affordance (the no-dead-button rule; unreachable today — members never see retired rows)", () => {
    render(
      <ul>
        <ScheduleRow
          schedule={SCHEDULE}
          retired
          isPM={false}
          {...noopHandlers}
        />
      </ul>,
    );
    expect(
      screen.queryByTestId("schedule-row-schedule-1-proposal-controls"),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Propose change" }),
    ).toBeNull();
  });

  it("an active row still carries the member's propose affordance", () => {
    render(
      <ul>
        <ScheduleRow
          schedule={SCHEDULE}
          retired={false}
          isPM={false}
          {...noopHandlers}
        />
      </ul>,
    );
    expect(
      screen.getByTestId("schedule-row-schedule-1-proposal-controls"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Propose change" })).toBeTruthy();
  });
});
