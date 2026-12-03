// Direct unit suite for src/data/task-validation.ts (F-028, PROP-4): every
// exported symbol of the module gets at least one direct assertion, with
// accept and reject paths per validation rule (photos, capture, completion,
// tags, location, identity normalization). Text assertions only, per the
// text-only rule. Test-only — no app code change.
import { describe, expect, it } from "vitest";
import {
  TASK_DESCRIPTION_MAX_LENGTH,
  TASK_LIFECYCLE_MESSAGES,
  TASK_LOCATION_NOTE_MAX_LENGTH,
  TASK_LOCATION_SOURCES,
  TASK_OWNER_PERMISSION_MESSAGES,
  TASK_PHOTO_MAX_COUNT,
  TASK_PHOTO_MIME_ALLOWLIST,
  TASK_RESIDENT_FIELD_MAX_LENGTH,
  TASK_SPECIALTY_TAG_MAX_COUNT,
  TASK_SPECIALTY_TAG_MAX_LENGTH,
  TASK_ZONE_ID_MAX_LENGTH,
  normalizeIdentity,
  taskTransitionRefusal,
  validateCompleteTask,
  validateNewTask,
  validateTaskPhotos,
  validateTaskTags,
  validateTaskZoneId,
  type ValidatedCompleteTask,
  type ValidatedCompleteTaskResult,
  type ValidatedNewTask,
  type ValidatedNewTaskResult,
  type ValidatedTaskTags,
  type ValidatedTaskTagsResult,
} from "./task-validation";
import type {
  GroundworkCompleteTaskInput,
  GroundworkNewTask,
  GroundworkNewTaskPhoto,
  GroundworkTaskLocation,
  GroundworkTaskTagUpdate,
} from "./types";

function photo(
  overrides: Partial<GroundworkNewTaskPhoto> = {},
): GroundworkNewTaskPhoto {
  return {
    bytes: new Uint8Array([137, 80, 78, 71]),
    filename: "photo.jpg",
    mime: "image/jpeg",
    ...overrides,
  };
}

describe("task-validation constants", () => {
  it("photo mime allowlist contains exactly the mimes capture accepts", () => {
    expect(TASK_PHOTO_MIME_ALLOWLIST).toEqual([
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);
  });

  it("photo count cap is 2 and location sources match the three capture sources", () => {
    expect(TASK_PHOTO_MAX_COUNT).toBe(2);
    expect(TASK_LOCATION_SOURCES).toEqual(["gps", "manual", "none"]);
  });

  it("text caps are positive, ordered seam sanity values", () => {
    expect(TASK_DESCRIPTION_MAX_LENGTH).toBeGreaterThan(0);
    expect(TASK_LOCATION_NOTE_MAX_LENGTH).toBeGreaterThan(0);
    expect(TASK_RESIDENT_FIELD_MAX_LENGTH).toBeGreaterThan(0);
    expect(TASK_SPECIALTY_TAG_MAX_COUNT).toBeGreaterThan(0);
    expect(TASK_SPECIALTY_TAG_MAX_LENGTH).toBeGreaterThan(0);
  });

  it("lifecycle refusal copy is pinned for board feedback (F-022/F-023)", () => {
    expect(TASK_LIFECYCLE_MESSAGES).toEqual({
      taskNotFound: "No task found for this id",
      assignPermission: "Only the property manager can assign tasks",
      assignNeedsPerson: "Choose a staff member to assign",
      tagsPermission: "Only the property manager can change task tags",
      tagsNothingToUpdate: "Choose a team or specialty tags to update",
      zonePermission: "Only the property manager can change a task's zone",
      zoneInvalid: "Choose a valid zone",
    });
  });

  it("owner-or-PM refusal copy is pinned (D2/D3)", () => {
    expect(TASK_OWNER_PERMISSION_MESSAGES).toEqual({
      release: "Only the task's owner or the property manager can release it",
      complete: "Only the task's owner or the property manager can mark it done",
    });
  });
});

describe("taskTransitionRefusal", () => {
  it("refuses claiming a done task, and claiming one already claimed or assigned", () => {
    expect(taskTransitionRefusal("claim", "done")).toBe(
      "A done task cannot be claimed",
    );
    expect(taskTransitionRefusal("claim", "new")).toBe(
      "This task is already claimed or assigned",
    );
    expect(taskTransitionRefusal("claim", "assigned")).toBe(
      "This task is already claimed or assigned",
    );
  });

  it("refuses assigning regardless of status", () => {
    expect(taskTransitionRefusal("assign", "new")).toBe(
      "A done task cannot be assigned",
    );
    expect(taskTransitionRefusal("assign", "assigned")).toBe(
      "A done task cannot be assigned",
    );
    expect(taskTransitionRefusal("assign", "done")).toBe(
      "A done task cannot be assigned",
    );
  });

  it("refuses releasing anything not claimed or assigned", () => {
    expect(taskTransitionRefusal("release", "new")).toBe(
      "Only a claimed or assigned task can be released",
    );
    expect(taskTransitionRefusal("release", "assigned")).toBe(
      "Only a claimed or assigned task can be released",
    );
    expect(taskTransitionRefusal("release", "done")).toBe(
      "Only a claimed or assigned task can be released",
    );
  });

  it("refuses completing an unclaimed task and re-completing a done one", () => {
    expect(taskTransitionRefusal("complete", "new")).toBe(
      "Claim or assign the task before completing it",
    );
    expect(taskTransitionRefusal("complete", "assigned")).toBe(
      "Claim or assign the task before completing it",
    );
    expect(taskTransitionRefusal("complete", "done")).toBe(
      "This task is already done",
    );
  });
});

describe("normalizeIdentity (F-025)", () => {
  it("trims and lowercases an email identity to the canonical form", () => {
    expect(normalizeIdentity("  Jo@Example.COM ")).toBe("jo@example.com");
  });

  it("passes empty input through unchanged per the current policy", () => {
    expect(normalizeIdentity("")).toBe("");
    expect(normalizeIdentity("   ")).toBe("");
  });
});

describe("validateTaskPhotos", () => {
  it("accepts a valid photo and trims its filename", () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const result = validateTaskPhotos([
      photo({ bytes, filename: "  front-bed.jpg " }),
    ]);
    expect(result).toEqual({
      ok: true,
      value: [{ bytes, filename: "front-bed.jpg", mime: "image/jpeg" }],
    });
  });

  it("accepts up to the photo count cap", () => {
    const result = validateTaskPhotos([photo(), photo()]);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toHaveLength(TASK_PHOTO_MAX_COUNT);
  });

  it("rejects non-array input", () => {
    expect(validateTaskPhotos("photo.jpg")).toEqual({
      ok: false,
      message: "Photos must be a list of files",
    });
  });

  it("rejects more than TASK_PHOTO_MAX_COUNT photos", () => {
    const result = validateTaskPhotos([
      photo(),
      photo(),
      photo(),
    ]);
    expect(result).toEqual({
      ok: false,
      message: `Attach at most ${TASK_PHOTO_MAX_COUNT} photos`,
    });
  });

  it("rejects photos whose bytes are missing, empty, or not a Uint8Array", () => {
    expect(validateTaskPhotos([photo({ bytes: undefined })])).toEqual({
      ok: false,
      message: "A photo could not be read",
    });
    expect(validateTaskPhotos([photo({ bytes: new Uint8Array(0) })])).toEqual({
      ok: false,
      message: "A photo could not be read",
    });
    expect(
      validateTaskPhotos([
        photo({ bytes: "not-bytes" as unknown as Uint8Array }),
      ]),
    ).toEqual({ ok: false, message: "A photo could not be read" });
    expect(validateTaskPhotos([null])).toEqual({
      ok: false,
      message: "A photo could not be read",
    });
  });

  it("rejects mimes outside the allowlist", () => {
    expect(validateTaskPhotos([photo({ mime: "image/gif" })])).toEqual({
      ok: false,
      message: "Photos must be JPEG, PNG, or WebP",
    });
    expect(validateTaskPhotos([photo({ mime: undefined })])).toEqual({
      ok: false,
      message: "Photos must be JPEG, PNG, or WebP",
    });
  });

  it("rejects photos with a missing or empty filename", () => {
    expect(validateTaskPhotos([photo({ filename: "" })])).toEqual({
      ok: false,
      message: "A photo is missing its filename",
    });
    expect(validateTaskPhotos([photo({ filename: "   " })])).toEqual({
      ok: false,
      message: "A photo is missing its filename",
    });
    expect(
      validateTaskPhotos([photo({ filename: undefined })]),
    ).toEqual({ ok: false, message: "A photo is missing its filename" });
  });
});

describe("validateNewTask", () => {
  it("accepts a text-only capture, defaulting photos/location/resident (F-008)", () => {
    const result: ValidatedNewTaskResult = validateNewTask({
      description: "  Trim the hedge  ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    const value: ValidatedNewTask = result.value;
    expect(value).toEqual({
      description: "Trim the hedge",
      photos: [],
      location: { source: "none" },
    });
  });

  it("accepts a GPS capture with coordinates and accuracy preserved", () => {
    const result = validateNewTask({
      description: "Broken tap",
      location: { source: "gps", lat: -33.8688, lon: 151.2093, accuracyM: 5 },
    });
    expect(result).toEqual({
      ok: true,
      value: {
        description: "Broken tap",
        photos: [],
        location: { source: "gps", lat: -33.8688, lon: 151.2093, accuracyM: 5 },
      },
    });
  });

  it("accepts a free-pin (manual) capture with the note trimmed", () => {
    const result = validateNewTask({
      description: "Ruts on path",
      location: { source: "manual", lat: 1, lon: 2, note: "  by the gate  " },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.location.note).toBe("by the gate");
  });

  it("accepts coordinate bounds inclusively (poles and antimeridian, F-010)", () => {
    const result = validateNewTask({
      description: "Edge fix",
      location: { source: "gps", lat: -90, lon: 180 },
    });
    expect(result.ok).toBe(true);
  });

  it("rejects a non-object or non-string/empty description", () => {
    expect(validateNewTask(null as unknown as GroundworkNewTask)).toEqual({
      ok: false,
      message: "Describe the task",
    });
    expect(
      validateNewTask({ description: 42 } as unknown as GroundworkNewTask),
    ).toEqual({
      ok: false,
      message: "Describe the task",
    });
    expect(validateNewTask({ description: "   " })).toEqual({
      ok: false,
      message: "Describe the task",
    });
  });

  it("rejects a description over TASK_DESCRIPTION_MAX_LENGTH", () => {
    expect(
      validateNewTask({
        description: "a".repeat(TASK_DESCRIPTION_MAX_LENGTH + 1),
      }),
    ).toEqual({
      ok: false,
      message: `Describe the task in ${TASK_DESCRIPTION_MAX_LENGTH} characters or fewer`,
    });
    expect(
      validateNewTask({
        description: "a".repeat(TASK_DESCRIPTION_MAX_LENGTH),
      }).ok,
    ).toBe(true);
  });

  it("rejects an invalid location source", () => {
    expect(
      validateNewTask({
        description: "x",
        location: { source: "approx" } as unknown as GroundworkTaskLocation,
      }),
    ).toEqual({ ok: false, message: "Choose a valid location source" });
    expect(
      validateNewTask({
        description: "x",
        location: { source: undefined } as unknown as GroundworkTaskLocation,
      }),
    ).toEqual({ ok: false, message: "Choose a valid location source" });
  });

  it("rejects non-finite coordinates and accuracy", () => {
    expect(
      validateNewTask({
        description: "x",
        location: { source: "gps", lat: Number.NaN },
      }),
    ).toEqual({ ok: false, message: "Enter a valid location" });
    expect(
      validateNewTask({
        description: "x",
        location: { source: "gps", accuracyM: Number.POSITIVE_INFINITY },
      }),
    ).toEqual({ ok: false, message: "Enter a valid location" });
  });

  it("rejects lat/lon out of bounds (F-010)", () => {
    expect(
      validateNewTask({
        description: "x",
        location: { source: "gps", lat: 90.1 },
      }),
    ).toEqual({ ok: false, message: "Enter a valid location" });
    expect(
      validateNewTask({
        description: "x",
        location: { source: "gps", lon: -180.1 },
      }),
    ).toEqual({ ok: false, message: "Enter a valid location" });
  });

  it("rejects a location note over TASK_LOCATION_NOTE_MAX_LENGTH", () => {
    expect(
      validateNewTask({
        description: "x",
        location: { source: "manual", note: "a".repeat(501) },
      }),
    ).toEqual({
      ok: false,
      message: `Keep the location note within ${TASK_LOCATION_NOTE_MAX_LENGTH} characters`,
    });
  });

  it("accepts a note at exactly the cap and drops a whitespace-only note", () => {
    const atCap = validateNewTask({
      description: "x",
      location: { source: "manual", note: "a".repeat(TASK_LOCATION_NOTE_MAX_LENGTH) },
    });
    expect(atCap.ok).toBe(true);
    if (atCap.ok) expect(atCap.value.location.note).toBeDefined();

    const blank = validateNewTask({
      description: "x",
      location: { source: "manual", note: "   " },
    });
    expect(blank.ok).toBe(true);
    if (blank.ok) expect(blank.value.location.note).toBeUndefined();
  });

  it("propagates photo rejections from validateTaskPhotos", () => {
    expect(
      validateNewTask({ description: "x", photos: [photo({ mime: "image/gif" })] }),
    ).toEqual({ ok: false, message: "Photos must be JPEG, PNG, or WebP" });
  });

  it("keeps resident-request fields optional at capture (F-007, §7.7)", () => {
    const result = validateNewTask({
      description: "Leaking gutter",
      resident: { unit: " Unit 12 ", luminRef: " L-77 ", requesterName: " Pat " },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.resident).toEqual({
        unit: "Unit 12",
        luminRef: "L-77",
        requesterName: "Pat",
      });
    }
  });

  it("drops empty resident fields and an all-empty resident object", () => {
    const partiallyEmpty = validateNewTask({
      description: "x",
      resident: { unit: "", luminRef: "L-1" },
    });
    expect(partiallyEmpty.ok).toBe(true);
    if (partiallyEmpty.ok) {
      expect(partiallyEmpty.value.resident).toEqual({ luminRef: "L-1" });
    }

    const allEmpty = validateNewTask({
      description: "x",
      resident: { unit: "", luminRef: "  ", requesterName: "" },
    });
    expect(allEmpty.ok).toBe(true);
    if (allEmpty.ok) expect(allEmpty.value.resident).toBeUndefined();
  });

  it("rejects resident fields over TASK_RESIDENT_FIELD_MAX_LENGTH", () => {
    const over = "a".repeat(TASK_RESIDENT_FIELD_MAX_LENGTH + 1);
    expect(
      validateNewTask({ description: "x", resident: { unit: over } }),
    ).toEqual({
      ok: false,
      message: `Keep the resident unit within ${TASK_RESIDENT_FIELD_MAX_LENGTH} characters`,
    });
    expect(
      validateNewTask({ description: "x", resident: { luminRef: over } }),
    ).toEqual({
      ok: false,
      message: `Keep the resident Lumin ref within ${TASK_RESIDENT_FIELD_MAX_LENGTH} characters`,
    });
    expect(
      validateNewTask({ description: "x", resident: { requesterName: over } }),
    ).toEqual({
      ok: false,
      message: `Keep the resident requester name within ${TASK_RESIDENT_FIELD_MAX_LENGTH} characters`,
    });
  });

  it("accepts resident fields at exactly the cap", () => {
    const atCap = validateNewTask({
      description: "x",
      resident: { requesterName: "a".repeat(TASK_RESIDENT_FIELD_MAX_LENGTH) },
    });
    expect(atCap.ok).toBe(true);
  });
});

describe("validateCompleteTask (F-021, §7.5)", () => {
  it("accepts a note-only completion with the note trimmed", () => {
    const result: ValidatedCompleteTaskResult = validateCompleteTask({
      note: "  Replaced washer.  ",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    const value: ValidatedCompleteTask = result.value;
    expect(value).toEqual({ note: "Replaced washer.", photos: [] });
  });

  it("accepts a photo-only completion with the note undefined", () => {
    const bytes = new Uint8Array([137, 80, 78, 71]);
    const result = validateCompleteTask({ photos: [photo({ bytes })] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.note).toBeUndefined();
      expect(result.value.photos).toEqual([
        { bytes, filename: "photo.jpg", mime: "image/jpeg" },
      ]);
    }
  });

  it("accepts note and photos together, and drops a whitespace-only note", () => {
    const both = validateCompleteTask({ note: " done ", photos: [photo()] });
    expect(both.ok).toBe(true);
    if (both.ok) expect(both.value.note).toBe("done");

    const blank = validateCompleteTask({ note: "   " });
    expect(blank.ok).toBe(true);
    if (blank.ok) expect(blank.value.note).toBeUndefined();
  });

  it("rejects a non-object input", () => {
    expect(
      validateCompleteTask(null as unknown as GroundworkCompleteTaskInput),
    ).toEqual({ ok: false, message: "Add a completion note or photo" });
  });

  it("rejects a note over TASK_DESCRIPTION_MAX_LENGTH", () => {
    expect(
      validateCompleteTask({
        note: "a".repeat(TASK_DESCRIPTION_MAX_LENGTH + 1),
      }),
    ).toEqual({
      ok: false,
      message: `Keep the note within ${TASK_DESCRIPTION_MAX_LENGTH} characters`,
    });
  });

  it("accepts a note at exactly TASK_DESCRIPTION_MAX_LENGTH", () => {
    const atCap = validateCompleteTask({
      note: "a".repeat(TASK_DESCRIPTION_MAX_LENGTH),
    });
    expect(atCap.ok).toBe(true);
    if (atCap.ok) expect(atCap.value.note).toHaveLength(TASK_DESCRIPTION_MAX_LENGTH);
  });

  it("propagates photo rejections from validateTaskPhotos", () => {
    expect(
      validateCompleteTask({
        photos: "photo.jpg",
      } as unknown as GroundworkCompleteTaskInput),
    ).toEqual({ ok: false, message: "Photos must be a list of files" });
  });
});

describe("validateTaskTags (F-021, D3)", () => {
  it("accepts a team tag from the canonical list", () => {
    const result: ValidatedTaskTagsResult = validateTaskTags({
      team: "gardening",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected ok");
    const value: ValidatedTaskTags = result.value;
    expect(value).toEqual({ team: "gardening" });
  });

  it("accepts team null (clearing the tag) and a combined team + specialty update", () => {
    expect(validateTaskTags({ team: null })).toEqual({ ok: true, value: { team: null } });
    expect(
      validateTaskTags({ team: "lawn", specialtyTags: [" Irrigation "] }),
    ).toEqual({ ok: true, value: { team: "lawn", specialtyTags: ["Irrigation"] } });
  });

  it("rejects a team outside GROUNDWORK_TASK_TEAMS", () => {
    expect(
      validateTaskTags({ team: "watering" } as unknown as GroundworkTaskTagUpdate),
    ).toEqual({
      ok: false,
      message: "Choose a valid team",
    });
  });

  it("rejects a non-object update and an update with nothing to change", () => {
    expect(
      validateTaskTags(null as unknown as GroundworkTaskTagUpdate),
    ).toEqual({ ok: false, message: TASK_LIFECYCLE_MESSAGES.tagsNothingToUpdate });
    expect(validateTaskTags({})).toEqual({
      ok: false,
      message: TASK_LIFECYCLE_MESSAGES.tagsNothingToUpdate,
    });
  });

  it("rejects specialty tags that are not a list or exceed the count cap", () => {
    expect(
      validateTaskTags({
        specialtyTags: "irrigation",
      } as unknown as GroundworkTaskTagUpdate),
    ).toEqual({
      ok: false,
      message: "Specialty tags must be a list",
    });
    expect(
      validateTaskTags({
        specialtyTags: Array.from(
          { length: TASK_SPECIALTY_TAG_MAX_COUNT + 1 },
          (_, i) => `tag-${i}`,
        ),
      }),
    ).toEqual({
      ok: false,
      message: `Use at most ${TASK_SPECIALTY_TAG_MAX_COUNT} specialty tags`,
    });
  });

  it("rejects empty and over-length specialty tags", () => {
    expect(validateTaskTags({ specialtyTags: ["  "] })).toEqual({
      ok: false,
      message: "Specialty tags cannot be empty",
    });
    expect(
      validateTaskTags({
        specialtyTags: [42],
      } as unknown as GroundworkTaskTagUpdate),
    ).toEqual({
      ok: false,
      message: "Specialty tags cannot be empty",
    });
    expect(
      validateTaskTags({
        specialtyTags: ["a".repeat(TASK_SPECIALTY_TAG_MAX_LENGTH + 1)],
      }),
    ).toEqual({
      ok: false,
      message: `Keep specialty tags within ${TASK_SPECIALTY_TAG_MAX_LENGTH} characters`,
    });
  });

  it("accepts specialty tags at exactly the caps, trimmed", () => {
    const result = validateTaskTags({
      specialtyTags: [
        "  irrigation  ",
        "a".repeat(TASK_SPECIALTY_TAG_MAX_LENGTH),
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.specialtyTags).toEqual([
        "irrigation",
        "a".repeat(TASK_SPECIALTY_TAG_MAX_LENGTH),
      ]);
    }
  });

  it("accepts the full specialty tag count cap", () => {
    const result = validateTaskTags({
      specialtyTags: Array.from(
        { length: TASK_SPECIALTY_TAG_MAX_COUNT },
        (_, i) => `tag-${i}`,
      ),
    });
    expect(result.ok).toBe(true);
  });
});

describe("validateTaskZoneId (F-048, gv-tester)", () => {
  it("null clears: ok with an undefined value", () => {
    expect(validateTaskZoneId(null)).toEqual({ ok: true, value: undefined });
  });

  it("a well-formed id passes through trimmed", () => {
    const result = validateTaskZoneId("  zone-alpha  ");
    expect(result).toEqual({ ok: true, value: "zone-alpha" });
  });

  it("refuses a non-string (defensive shape check)", () => {
    // The signature says string | null; a JS caller can still pass anything.
    const result = validateTaskZoneId(42 as unknown as string);
    expect(result).toEqual({
      ok: false,
      message: TASK_LIFECYCLE_MESSAGES.zoneInvalid,
    });
  });

  it("refuses empty and whitespace-only ids", () => {
    for (const bad of ["", "   ", "\t\n"]) {
      expect(validateTaskZoneId(bad)).toMatchObject({
        ok: false,
        message: TASK_LIFECYCLE_MESSAGES.zoneInvalid,
      });
    }
  });

  it("accepts an id at the 200-character cap, refuses one over", () => {
    const atCap = "z".repeat(TASK_ZONE_ID_MAX_LENGTH);
    expect(validateTaskZoneId(atCap)).toMatchObject({ ok: true, value: atCap });
    const over = "z".repeat(TASK_ZONE_ID_MAX_LENGTH + 1);
    expect(validateTaskZoneId(over)).toMatchObject({
      ok: false,
      message: TASK_LIFECYCLE_MESSAGES.zoneInvalid,
    });
  });

  it("validateNewTask normalizes the zone: trimmed in, whitespace refused", () => {
    const ok = validateNewTask({ description: "Rake", zoneId: " zone-9 " });
    expect(ok).toMatchObject({ ok: true, value: { zoneId: "zone-9" } });
    const refused = validateNewTask({ description: "Rake", zoneId: "   " });
    expect(refused).toMatchObject({
      ok: false,
      message: TASK_LIFECYCLE_MESSAGES.zoneInvalid,
    });
  });

  it("validateNewTask omits the zone key entirely when no zone was picked", () => {
    const result = validateNewTask({ description: "Rake" });
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect("zoneId" in result.value).toBe(false);
  });
});
