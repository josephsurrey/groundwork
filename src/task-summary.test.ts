import { describe, expect, it } from "vitest";
import {
  formatCoordinates,
  formatLocationSummary,
  formatTaskDate,
  formatTaskShortDate,
  taskEventSummaries,
} from "./task-summary";
import type {
  GroundworkTaskEvent,
  GroundworkTaskEventPayload,
  GroundworkTaskEventType,
} from "./data/types";

describe("formatLocationSummary (F-011)", () => {
  it("shows the note when there is one, trimmed", () => {
    expect(
      formatLocationSummary({
        source: "manual",
        note: "  Villa 12 back gate  ",
      }),
    ).toBe("Villa 12 back gate");
    expect(
      formatLocationSummary({
        source: "gps",
        lat: 51.5,
        lon: -0.1,
        accuracyM: 12,
        note: "Villa 12 back gate",
      }),
    ).toBe("Villa 12 back gate");
  });

  it("shows the GPS marker for a fix without a note", () => {
    expect(
      formatLocationSummary({
        source: "gps",
        lat: 51.5,
        lon: -0.1,
        accuracyM: 12,
      }),
    ).toBe("GPS");
  });

  it("shows the GPS marker when the note is whitespace-only (gv-tester)", () => {
    // A note that trims to nothing is no note: the marker, not "No location",
    // because a real fix exists — and not the whitespace itself.
    expect(
      formatLocationSummary({
        source: "gps",
        lat: 51.5,
        lon: -0.1,
        accuracyM: 12,
        note: "   ",
      }),
    ).toBe("GPS");
  });

  it("shows No location when the capture had neither (source none)", () => {
    expect(formatLocationSummary({ source: "none" })).toBe("No location");
    expect(formatLocationSummary({ source: "manual", note: "   " })).toBe(
      "No location",
    );
  });
});

describe("formatTaskDate (F-011)", () => {
  it("formats a timestamp as '30 Nov 2026, 14:05' in local time", () => {
    // Built from local wall-clock components so the expectation holds in
    // every timezone (the ISO round-trip lands on the same wall clock).
    const iso = new Date(2026, 10, 30, 14, 5).toISOString();
    expect(formatTaskDate(iso)).toBe("30 Nov 2026, 14:05");
  });

  it("pads single-digit months, days, hours, and minutes", () => {
    const iso = new Date(2026, 0, 3, 7, 5).toISOString();
    expect(formatTaskDate(iso)).toBe("3 Jan 2026, 07:05");
  });

  it("returns the raw string when the timestamp is unparseable", () => {
    expect(formatTaskDate("not-a-date")).toBe("not-a-date");
  });

  it("drops seconds from the timestamp (gv-tester)", () => {
    const iso = new Date(2026, 10, 30, 14, 5, 59).toISOString();
    expect(formatTaskDate(iso)).toBe("30 Nov 2026, 14:05");
  });
});

describe("formatTaskShortDate (F-022)", () => {
  it("formats a timestamp as '30 Nov 2026' without the time of day", () => {
    // Local wall-clock components, like formatTaskDate, so the expectation
    // holds in every timezone.
    const iso = new Date(2026, 10, 30, 14, 5).toISOString();
    expect(formatTaskShortDate(iso)).toBe("30 Nov 2026");
  });

  it("returns the raw string when the timestamp is unparseable", () => {
    expect(formatTaskShortDate("not-a-date")).toBe("not-a-date");
  });
});

describe("formatCoordinates (F-023)", () => {
  it("formats a fix as text, following the F-010 readout pattern", () => {
    expect(
      formatCoordinates({
        source: "gps",
        lat: 51.5074,
        lon: -0.1278,
        accuracyM: 12.4,
      }),
    ).toBe("51.5074, -0.1278 ±12 m");
  });

  it("drops the accuracy segment when unknown, and is null without a fix", () => {
    expect(formatCoordinates({ source: "gps", lat: 51.5, lon: -0.1 })).toBe(
      "51.5000, -0.1000",
    );
    expect(formatCoordinates({ source: "manual", note: "By the gate" })).toBe(
      null,
    );
    expect(formatCoordinates({ source: "none" })).toBe(null);
  });
});

describe("taskEventSummaries (F-023)", () => {
  const resolveName = (id: string) => (id === "a@x" ? "Ann" : id);
  const event = (
    id: string,
    type: GroundworkTaskEventType,
    payload: GroundworkTaskEventPayload,
  ): GroundworkTaskEvent => ({
    id,
    taskId: "task-0001",
    type,
    actorId: "a@x",
    at: "2026-11-30T14:05:00.000Z",
    payload,
  });

  it("summarizes each documented payload key", () => {
    const summaries = taskEventSummaries(
      [
        event("e1", "created", { description: "Rake the path" }),
        event("e2", "claimed", { ownerId: "a@x" }),
        event("e3", "assigned", { ownerId: "b@x" }),
        event("e4", "released", { previousOwnerId: "b@x" }),
        event("e5", "completed", {
          note: "Done",
          photoRefs: ["ref-1", "ref-2"],
        }),
      ],
      resolveName,
    );
    expect(summaries).toEqual([
      "Rake the path",
      "Owner: Ann",
      "Assigned to b@x",
      "Previous owner: b@x",
      "Note: Done — 2 completion photos",
    ]);
  });

  it("walks tag events chronologically so each shows old → new", () => {
    const summaries = taskEventSummaries(
      [
        event("e1", "created", {}),
        event("e2", "tagged", { team: "gardening", specialtyTags: [] }),
        event("e3", "tagged", { team: "lawn", specialtyTags: ["irrigation"] }),
        event("e4", "tagged", { team: null, specialtyTags: [] }),
      ],
      resolveName,
    );
    expect(summaries).toEqual([
      null,
      "Team: untagged → gardening",
      "Team: gardening → lawn; Specialty: none → irrigation",
      "Team: lawn → untagged; Specialty: irrigation → none",
    ]);
  });

  it("summarizes as null when a payload adds nothing visible", () => {
    const summaries = taskEventSummaries(
      [
        event("e1", "created", {}),
        event("e2", "claimed", {}),
        event("e3", "completed", {}),
      ],
      resolveName,
    );
    expect(summaries).toEqual([null, null, null]);
  });
});

describe("taskEventSummaries - zone walk (F-048)", () => {
  const resolveName = (id: string) => (id === "a@x" ? "Ann" : id);
  /** F-048: the zone-name resolver (id → display name). */
  const resolveZoneName = (zoneId: string) =>
    zoneId === "zone-alpha" ? "Alpha Park" : zoneId;
  const event = (
    id: string,
    type: GroundworkTaskEventType,
    payload: GroundworkTaskEventPayload,
  ): GroundworkTaskEvent => ({
    id,
    taskId: "task-0001",
    type,
    actorId: "a@x",
    at: "2026-11-30T14:05:00.000Z",
    payload,
  });

  it("a created event with a zone seeds the walk and shows on the line", () => {
    const summaries = taskEventSummaries(
      [event("e1", "created", { description: "Rake the path", zoneId: "zone-alpha" })],
      resolveName,
      resolveZoneName,
    );
    expect(summaries).toEqual(["Rake the path — Zone: Alpha Park"]);
  });

  it("a zone-less capture's created line omits the zone", () => {
    const summaries = taskEventSummaries(
      [event("e1", "created", { description: "Rake the path" })],
      resolveName,
      resolveZoneName,
    );
    expect(summaries).toEqual(["Rake the path"]);
  });

  it("a zoned event shows prior value → corrected value", () => {
    const summaries = taskEventSummaries(
      [
        event("e1", "created", { description: "Rake the path" }),
        event("e2", "zoned", { zoneId: "zone-alpha" }),
      ],
      resolveName,
      resolveZoneName,
    );
    expect(summaries).toEqual(["Rake the path", "Zone: none → Alpha Park"]);
  });

  it("a second correction walks from the accumulated state", () => {
    const summaries = taskEventSummaries(
      [
        event("e1", "created", { description: "Rake", zoneId: "zone-alpha" }),
        event("e2", "zoned", { zoneId: "zone-beta" }),
        event("e3", "zoned", { zoneId: null }),
      ],
      resolveName,
      resolveZoneName,
    );
    // zone-beta has no resolver entry: the id itself is the honest fallback.
    expect(summaries).toEqual([
      "Rake — Zone: Alpha Park",
      "Zone: Alpha Park → zone-beta",
      "Zone: zone-beta → none",
    ]);
  });

  it("an unknown zone id resolves through the resolver's fallback", () => {
    const summaries = taskEventSummaries(
      [event("e1", "created", { zoneId: "zone-retired" })],
      resolveName,
      resolveZoneName,
    );
    expect(summaries).toEqual(["Zone: zone-retired"]);
  });
});
