// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { formatLocationSummary, formatTaskDate, formatTaskShortDate } from "./task-summary";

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
