import { describe, expect, it, vi } from "vitest";
import {
  createRecordingEmailSender,
  createResendEmailSender,
} from "./email-sender";

// F-077 email-sender seam tests (deliverable 2): the recording double's
// copy-out semantics and the Resend-compatible HTTP implementation's
// outcome mapping. The API key below is a fake test literal — the real key
// lives in the edge function's env config, never in the repo (§8, §7.13).

const MESSAGE = {
  to: "pm@groundwork.test",
  subject: "Groundwork daily digest 2026-12-12",
  text: "Open tasks: 2\nOverdue tasks: 1\n",
};

describe("recording email sender (dev/E2E double)", () => {
  it("records every send with its message and always succeeds", async () => {
    const at = vi.fn(() => "2026-12-12T09:00:00.000Z");
    const sender = createRecordingEmailSender(at);
    const first = await sender.send(MESSAGE);
    const second = await sender.send({ ...MESSAGE, to: "pm2@groundwork.test" });
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    const sends = sender.sends();
    expect(sends).toHaveLength(2);
    expect(sends[0].at).toBe("2026-12-12T09:00:00.000Z");
    expect(sends[0].message).toEqual(MESSAGE);
    expect(sends[1].message.to).toBe("pm2@groundwork.test");
  });

  it("sends() hands out copies — mutating a returned record cannot corrupt the buffer", async () => {
    const sender = createRecordingEmailSender(() => "2026-12-12T09:00:00.000Z");
    await sender.send(MESSAGE);
    const sends = sender.sends();
    sends[0].message.to = "tampered@groundwork.test";
    sends[0].message.text = "tampered";
    sends.pop();
    expect(sender.sends()).toEqual([
      { at: "2026-12-12T09:00:00.000Z", message: MESSAGE },
    ]);
  });

  it("reset() clears the buffer (scenario isolation)", async () => {
    const sender = createRecordingEmailSender();
    await sender.send(MESSAGE);
    expect(sender.sends()).toHaveLength(1);
    sender.reset();
    expect(sender.sends()).toEqual([]);
  });
});

describe("Resend-compatible sender (selected only when the env key exists)", () => {
  it("POSTs the message to the provider endpoint with the key in the Authorization header", async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response("{}", { status: 200 }),
    );
    const sender = createResendEmailSender({
      apiKey: "test-only-not-a-secret",
      from: "Groundwork <grounds@groundwork.test>",
      fetchImpl,
    });
    const outcome = await sender.send(MESSAGE);
    expect(outcome).toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Authorization: "Bearer test-only-not-a-secret",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(String(init?.body))).toEqual({
      from: "Groundwork <grounds@groundwork.test>",
      to: MESSAGE.to,
      subject: MESSAGE.subject,
      text: MESSAGE.text,
    });
  });

  it("a non-2xx maps to a failed outcome with the status — never a throw", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response("quota", { status: 429 }),
    );
    const sender = createResendEmailSender({
      apiKey: "test-only-not-a-secret",
      from: "Groundwork <grounds@groundwork.test>",
      fetchImpl,
    });
    const outcome = await sender.send(MESSAGE);
    expect(outcome).toEqual({
      ok: false,
      statusCode: 429,
      message: "Email provider returned HTTP 429",
    });
  });

  it("a network failure maps to a failed outcome with the error message", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    });
    const sender = createResendEmailSender({
      apiKey: "test-only-not-a-secret",
      from: "Groundwork <grounds@groundwork.test>",
      fetchImpl,
    });
    const outcome = await sender.send(MESSAGE);
    expect(outcome).toEqual({
      ok: false,
      message: "getaddrinfo ENOTFOUND",
    });
  });
});
