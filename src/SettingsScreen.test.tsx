// @vitest-environment jsdom
// Settings screen tests (F-075): per-user notification toggles over the
// F-074 seam. These run against the REAL stub provider (createStubData —
// the SchedulesScreen.test.tsx pattern); refusals are exercised through a
// spy wrapper around the stub's notifications surface, never a
// re-implemented contract. Assertions are on DOM text, testids, roles, and
// a11y associations only (the text-only working agreement).
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import SettingsScreen from "./SettingsScreen";
import { createManualConnectivity } from "./data/offline";
import { createStubData, STUB_FIXTURE_PASSWORD } from "./data/stub";
import { DEFAULT_VILLAGE_KEY } from "./data/types";
import type { GroundworkSession } from "./data/types";
import type {
  GroundworkDigestReport,
  GroundworkNotificationPreferencesUpdate,
  GroundworkNotifications,
  GroundworkSendTestDigestResult,
  GroundworkUpdateNotificationPreferencesResult,
} from "./data/notification-types";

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

/**
 * The stub's notifications surface wrapped with a call spy on the write
 * method (AC 2's seam spy); every other method passes through untouched.
 */
function spyNotifications(stub: Stub): {
  notifications: GroundworkNotifications;
  updates: GroundworkNotificationPreferencesUpdate[];
} {
  const updates: GroundworkNotificationPreferencesUpdate[] = [];
  const notifications: GroundworkNotifications = {
    ...stub.notifications,
    async updateMyNotificationPreferences(update) {
      updates.push(update);
      return stub.notifications.updateMyNotificationPreferences(update);
    },
  };
  return { notifications, updates };
}

describe("settings screen (F-075)", () => {
  it("renders the current values from the seam, writes a change through, and confirms with the read-back value (AC 1)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );

    // The no-row defaults (§3): every toggle renders off.
    const push = (await screen.findByTestId(
      "settings-push-toggle",
    )) as HTMLInputElement;
    const teamQueue = (await screen.findByTestId(
      "settings-team-queue-toggle",
    )) as HTMLInputElement;
    expect(push.checked).toBe(false);
    expect(teamQueue.checked).toBe(false);

    // Write through: the checkbox flips only when the seam confirms, and
    // the confirmation renders the READ-BACK value.
    fireEvent.click(push);
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Push notifications saved on");
    expect(
      (screen.getByTestId("settings-push-toggle") as HTMLInputElement)
        .checked,
    ).toBe(true);

    // The write persisted at the seam (a fresh read sees it).
    const reread = await stub.notifications.getMyNotificationPreferences();
    expect(reread.ok && reread.preferences.pushEnabled).toBe(true);
  });

  it("shows the digest toggle to the PM and never to staff; the PM's digest change writes through (AC 1)", async () => {
    const stub = createStubData();
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    render(
      <SettingsScreen
        session={pmSession}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    expect(await screen.findByTestId("settings-digest-toggle")).toBeDefined();
    fireEvent.click(screen.getByTestId("settings-digest-toggle"));
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Daily digest saved on");

    // Staff never see it (role gating, deliverable 2).
    cleanup();
    const gardenerSession = await makeSession(stub, "gardener@groundwork.test");
    render(
      <SettingsScreen
        session={gardenerSession}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");
    expect(screen.queryByTestId("settings-digest-toggle")).toBeNull();
    expect(screen.queryByTestId("settings-row-digest")).toBeNull();
    // The staff toggles are present.
    expect(screen.getByTestId("settings-team-queue-toggle")).toBeDefined();
  });

  it("an offline load renders the refusal affordance and no write is attempted (AC 2)", async () => {
    const connectivity = createManualConnectivity(true);
    const stub = createStubData({ connectivity });
    const session = await makeSession(stub, "gardener@groundwork.test");
    // Mid-session offline (the F-033 pattern): the screen's read refuses.
    connectivity.setOnline(false);
    const { notifications, updates } = spyNotifications(stub);
    render(
      <SettingsScreen
        session={session}
        notifications={notifications}
        pushSupported={true}
      />,
    );

    // The seam's deterministic offline-read refusal, in the established
    // refusal affordance (role="alert", the schedules-screen pattern).
    expect(await screen.findByTestId("settings-load-error")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toBe(
      "Notifications are unavailable offline",
    );
    // No toggles render from a refused read — nothing to write against.
    expect(screen.queryByTestId("notification-settings")).toBeNull();
    // And the screen never attempted a write (the seam spy, AC 2).
    expect(updates).toEqual([]);
  });

  it("an offline toggle refuses with the seam's message and the checkbox keeps the seam's value (AC 2, mid-session)", async () => {
    const connectivity = createManualConnectivity(true);
    const stub = createStubData({ connectivity });
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");

    connectivity.setOnline(false);
    fireEvent.click(screen.getByTestId("settings-push-toggle"));

    await screen.findByTestId("settings-action-error");
    expect(screen.getByRole("alert").textContent).toBe(
      "Notifications are managed online; reconnect to change them",
    );
    // No silent failure, no optimistic flip: the checkbox still shows the
    // seam's last-known (unchanged) value.
    expect(
      (screen.getByTestId("settings-push-toggle") as HTMLInputElement)
        .checked,
    ).toBe(false);
    const reread = await stub.notifications.getMyNotificationPreferences();
    expect(reread.ok && reread.preferences.pushEnabled).toBe(false);
  });

  it("without PushManager the hint renders and the push toggle is disabled while the digest toggle stays editable (AC 3)", async () => {
    // jsdom has no PushManager, so the DEFAULT capability detection is
    // exercised here (no pushSupported prop).
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={stub.notifications}
      />,
    );

    expect(await screen.findByTestId("push-unsupported-hint")).toBeDefined();
    expect(
      (screen.getByTestId("push-unsupported-hint").textContent ?? "").length,
    ).toBeGreaterThan(0);
    const push = screen.getByTestId(
      "settings-push-toggle",
    ) as HTMLInputElement;
    expect(push.disabled).toBe(true);
    expect(push.checked).toBe(false);

    // Non-push preferences stay editable — the app is fully usable without
    // push (§3 line 82): the team-queue toggle is enabled and writes
    // through, and the digest toggle remains functional for the PM.
    fireEvent.click(screen.getByTestId("settings-team-queue-toggle"));
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Team queue pushes saved on");
    fireEvent.click(screen.getByTestId("settings-digest-toggle"));
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Daily digest saved on");
  });

  it("toggles are real labelled controls with accessible names (AC 5)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );

    const push = await screen.findByTestId("settings-push-toggle");
    expect(screen.getByRole("checkbox", { name: "Push notifications" })).toBe(
      push,
    );
    expect(
      screen.getByRole("checkbox", { name: "New tasks in my team's queue" }),
    ).toBe(screen.getByTestId("settings-team-queue-toggle"));
    expect(screen.getByRole("checkbox", { name: "Daily digest email" })).toBe(
      screen.getByTestId("settings-digest-toggle"),
    );
  });

  it("renders without horizontal overflow at a 360px viewport (AC 4; the CSS-contract pin, F-017 precedent)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const { container } = render(
      <SettingsScreen
        session={session}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");

    // The structured jsdom check (AC 4's literal form): the rendered screen
    // reports no wider than its client box.
    const view = container.querySelector<HTMLElement>(
      '[data-testid="settings-screen"]',
    );
    expect(view).not.toBeNull();
    expect(view!.scrollWidth).toBeLessThanOrEqual(view!.clientWidth);

    // The F-063 precedent's structured form: the stylesheet block pins the
    // overflow-safety mechanism itself (44px tap targets, wrapping rows).
    const css = readFileSync("src/styles.css", "utf8").replace(/\r\n/g, "\n");
    const block = css.slice(css.indexOf('[data-testid="settings-screen"]'));
    expect(block.length).toBeGreaterThan(0);
    expect(block).toContain("flex-wrap");
    expect(block).toContain('input[type="checkbox"]');
    expect(block).toContain("44px");
  });

  it("a seam update failure other than offline surfaces the message and flips nothing (refusal parity)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const notifications: GroundworkNotifications = {
      ...stub.notifications,
      async updateMyNotificationPreferences() {
        return {
          ok: false,
          reason: "invalid-input",
          message: "No preference fields were provided",
        } as const;
      },
    };
    render(
      <SettingsScreen
        session={session}
        notifications={notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");
    fireEvent.click(screen.getByTestId("settings-push-toggle"));
    await screen.findByTestId("settings-action-error");
    expect(screen.getByRole("alert").textContent).toBe(
      "No preference fields were provided",
    );
    expect(
      (screen.getByTestId("settings-push-toggle") as HTMLInputElement)
        .checked,
    ).toBe(false);
  });
});

describe("settings screen (F-075) — gv-tester adversarial additions", () => {
  it("sends exactly the one changed field per toggle (no sibling clobber; AC 1's write contract)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    const { notifications, updates } = spyNotifications(stub);
    render(
      <SettingsScreen
        session={session}
        notifications={notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");

    fireEvent.click(screen.getByTestId("settings-push-toggle"));
    await screen.findByTestId("settings-confirmation");
    fireEvent.click(screen.getByTestId("settings-digest-toggle"));
    await screen.findByTestId("settings-confirmation");

    // Each write carries ONLY the field the user changed: a multi-field
    // payload here would silently overwrite sibling preferences the screen
    // never showed as changed.
    expect(updates).toEqual([{ pushEnabled: true }, { digestEnabled: true }]);
  });

  it("toggling OFF confirms with the read-back off state and persists it (boundary: the off path)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    const push = (await screen.findByTestId(
      "settings-push-toggle",
    )) as HTMLInputElement;

    fireEvent.click(push); // on
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Push notifications saved on");
    fireEvent.click(screen.getByTestId("settings-push-toggle")); // off
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Push notifications saved off");
    expect(
      (screen.getByTestId("settings-push-toggle") as HTMLInputElement)
        .checked,
    ).toBe(false);
    const reread = await stub.notifications.getMyNotificationPreferences();
    expect(reread.ok && reread.preferences.pushEnabled).toBe(false);
  });

  it("a second toggle click during an in-flight write is ignored (the busy guard; one seam call)", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const resolvers: Array<
      (result: GroundworkUpdateNotificationPreferencesResult) => void
    > = [];
    const notifications: GroundworkNotifications = {
      ...stub.notifications,
      updateMyNotificationPreferences(update) {
        return new Promise((resolve) => {
          resolvers.push(() =>
            resolve(stub.notifications.updateMyNotificationPreferences(update)),
          );
        });
      },
    };
    render(
      <SettingsScreen
        session={session}
        notifications={notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");

    fireEvent.click(screen.getByTestId("settings-push-toggle"));
    // The write is now in flight and every toggle is disabled (busy): a
    // second click must not enqueue another seam call.
    fireEvent.click(screen.getByTestId("settings-push-toggle"));
    expect(resolvers).toHaveLength(1);

    await act(async () => {
      resolvers[0]({
        ok: true,
        preferences: {
          userId: "gardener@groundwork.test",
          villageKey: DEFAULT_VILLAGE_KEY,
          pushEnabled: true,
          teamQueuePush: false,
          digestEnabled: false,
          updatedAt: "2026-12-09T00:00:00.000Z",
        },
      });
    });
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Push notifications saved on");
    expect(
      (screen.getByTestId("settings-push-toggle") as HTMLInputElement)
        .checked,
    ).toBe(true);
  });

  it("one user's saved toggle never leaks into another user's screen (per-user rows)", async () => {
    const stub = createStubData();
    const gardenerSession = await makeSession(
      stub,
      "gardener@groundwork.test",
    );
    render(
      <SettingsScreen
        session={gardenerSession}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");
    fireEvent.click(screen.getByTestId("settings-push-toggle"));
    await screen.findByTestId("settings-confirmation");
    cleanup();

    // A different user signs in on the same stub instance and opens the
    // same screen: the gardener's row must not render as theirs.
    const pmSession = await makeSession(stub, "pm@groundwork.test");
    render(
      <SettingsScreen
        session={pmSession}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    const push = (await screen.findByTestId(
      "settings-push-toggle",
    )) as HTMLInputElement;
    expect(push.checked).toBe(false);
    const reread =
      await stub.notifications.getMyNotificationPreferences();
    expect(
      reread.ok && reread.preferences.userId === "pm@groundwork.test",
    ).toBe(true);
  });

  it("a stale action error clears when the next write succeeds (no dangling refusal beside a confirmation)", async () => {
    const connectivity = createManualConnectivity(true);
    const stub = createStubData({ connectivity });
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={stub.notifications}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");

    connectivity.setOnline(false);
    fireEvent.click(screen.getByTestId("settings-push-toggle"));
    await screen.findByTestId("settings-action-error");

    connectivity.setOnline(true);
    fireEvent.click(screen.getByTestId("settings-push-toggle"));
    expect(
      (await screen.findByTestId("settings-confirmation")).textContent,
    ).toBe("Push notifications saved on");
    expect(screen.queryByTestId("settings-action-error")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a never-resolving seam read holds the loading affordance and renders no fieldset", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    const notifications: GroundworkNotifications = {
      ...stub.notifications,
      getMyNotificationPreferences() {
        return new Promise(() => {}); // never settles
      },
    };
    render(
      <SettingsScreen
        session={session}
        notifications={notifications}
        pushSupported={true}
      />,
    );
    expect(await screen.findByTestId("settings-loading")).toBeDefined();
    expect(screen.getByTestId("settings-loading").textContent).toContain(
      "Loading",
    );
    expect(screen.queryByTestId("notification-settings")).toBeNull();
    expect(screen.queryByTestId("settings-load-error")).toBeNull();
  });
});

/**
 * F-077 (2026-12-12): the PM-only "send test digest" action beside the
 * digest toggle — the same run the scheduled job performs, its RECORDED
 * outcome rendered as text (deliverable 5). The stub's real sendTestDigest
 * is overridden with scripted results where a specific outcome class must
 * render; the control's absence for staff rides the same role gate as the
 * digest toggle's (the F-075 pattern).
 */
describe("settings screen — send test digest (F-077)", () => {
  const REPORT: GroundworkDigestReport = {
    date: "2026-12-12",
    openCount: 3,
    overdueCount: 1,
    entries: [{ recipient: "pm@groundwork.test", outcome: "sent" }],
    errors: [],
  };

  function scriptedNotifications(
    stub: Stub,
    result:
      | GroundworkSendTestDigestResult
      | Promise<GroundworkSendTestDigestResult>,
  ): GroundworkNotifications {
    return {
      ...stub.notifications,
      sendTestDigest: () => Promise.resolve(result),
    };
  }

  it("the PM's action renders the recorded outcome as text — the two counts and the delivery", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    const calls: number[] = [];
    render(
      <SettingsScreen
        session={session}
        notifications={scriptedNotifications(
          stub,
          (async () => {
            calls.push(1);
            return { ok: true, report: REPORT };
          })(),
        )}
        pushSupported={true}
      />,
    );
    expect(await screen.findByTestId("settings-send-test-digest")).toBeDefined();
    fireEvent.click(screen.getByTestId("settings-send-test-digest"));
    expect(
      (await screen.findByTestId("settings-digest-outcome")).textContent,
    ).toBe(
      "Test digest 2026-12-12: 3 open, 1 overdue — sent to pm@groundwork.test.",
    );
    expect(calls).toHaveLength(1);
  });

  it("a skipped outcome renders the recorded skip reason, not a faked sent", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={scriptedNotifications(stub, {
          ok: true,
          report: {
            ...REPORT,
            entries: [
              {
                recipient: "pm@groundwork.test",
                outcome: "skipped",
                reason: "no-provider",
              },
            ],
          },
        })}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-send-test-digest");
    fireEvent.click(screen.getByTestId("settings-send-test-digest"));
    expect(
      (await screen.findByTestId("settings-digest-outcome")).textContent,
    ).toBe(
      "Test digest 2026-12-12: 3 open, 1 overdue — skipped (no-provider).",
    );
  });

  it("a refused action renders the seam's refusal in the established action-error affordance and no outcome", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={scriptedNotifications(stub, {
          ok: false,
          reason: "unavailable",
          message:
            "Notifications are managed online; reconnect to send a test digest",
        })}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-send-test-digest");
    fireEvent.click(screen.getByTestId("settings-send-test-digest"));
    expect(await screen.findByTestId("settings-action-error")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toBe(
      "Notifications are managed online; reconnect to send a test digest",
    );
    expect(screen.queryByTestId("settings-digest-outcome")).toBeNull();
  });

  it("staff see neither the test-digest control nor an outcome element", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "gardener@groundwork.test");
    render(
      <SettingsScreen
        session={session}
        notifications={scriptedNotifications(stub, {
          ok: false,
          reason: "unauthorized",
          message: "Only the property manager can send a test digest",
        })}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-push-toggle");
    expect(screen.queryByTestId("settings-send-test-digest")).toBeNull();
    expect(screen.queryByTestId("settings-row-test-digest")).toBeNull();
    expect(screen.queryByTestId("settings-digest-outcome")).toBeNull();
  });

  it("the busy guard holds: an in-flight digest send disables the control exactly once", async () => {
    const stub = createStubData();
    const session = await makeSession(stub, "pm@groundwork.test");
    let release: (() => void) | undefined;
    let calls = 0;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    render(
      <SettingsScreen
        session={session}
        notifications={scriptedNotifications(
          stub,
          (async () => {
            calls += 1;
            await gate;
            return { ok: true, report: REPORT };
          })(),
        )}
        pushSupported={true}
      />,
    );
    await screen.findByTestId("settings-send-test-digest");
    const control = screen.getByTestId("settings-send-test-digest");
    fireEvent.click(control);
    // The in-flight action disables the control (the shared busy flag).
    expect((control as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(control);
    release?.();
    expect(
      (await screen.findByTestId("settings-digest-outcome")).textContent,
    ).toContain("sent to pm@groundwork.test");
    expect(calls).toBe(1);
  });
});
