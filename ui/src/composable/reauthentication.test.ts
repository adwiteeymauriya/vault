import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { freshPinia } from "~/tests/pinia";
import { ApiError } from "~/services/http.client";
import * as authApi from "~/services/auth.api";
import {
  requestConfirmation,
  SSO_REAUTH_CHANNEL,
  useReauthentication,
} from "./reauthentication";

vi.mock("~/services/auth.api");

beforeEach(() => {
  freshPinia();
  vi.mocked(authApi.reauthenticate).mockReset();
  useReauthentication().dismiss();
});

function challenge(): ApiError {
  return new ApiError(403, {
    RECENT_AUTHENTICATION_REQUIRED: "Confirm the password.",
  });
}

it("queues multiple challenges and completes every original promise", async () => {
  const reauth = useReauthentication();
  const first = vi
    .fn()
    .mockRejectedValueOnce(challenge())
    .mockResolvedValueOnce(undefined);
  const second = vi
    .fn()
    .mockRejectedValueOnce(challenge())
    .mockResolvedValueOnce(undefined);
  const firstResult = reauth.runWithReauth(first);
  const secondResult = reauth.runWithReauth(second);
  await vi.waitFor(() => {
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
  vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
  await expect(reauth.submit("correct-password")).resolves.toBe(true);
  await expect(Promise.all([firstResult, secondResult])).resolves.toEqual([
    undefined,
    undefined,
  ]);
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenCalledTimes(2);
});

it("opens the dialog for a challenge that skipped the global auth events", async () => {
  const reauth = useReauthentication();
  const action = vi
    .fn()
    .mockRejectedValueOnce(challenge())
    .mockResolvedValueOnce(undefined);
  expect(reauth.isOpen.value).toBe(false);
  const result = reauth.runWithReauth(action);
  // Nothing else opened it, so a parked action would wait forever.
  await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
  vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
  await reauth.submit("fixture-password");
  await expect(result).resolves.toBeUndefined();
  expect(reauth.isOpen.value).toBe(false);
});

it("keeps the reason a caller gave when it parks", async () => {
  const reauth = useReauthentication();
  const action = vi.fn().mockRejectedValueOnce(challenge());
  const result = reauth.runWithReauth(action, undefined, () =>
    requestConfirmation("Confirm it's you first."),
  );
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
  expect(reauth.reason.value).toBe("Confirm it's you first.");
  reauth.dismiss();
  await rejected;
});

it("returns retry failures to the operation without calling them password errors", async () => {
  const reauth = useReauthentication();
  const failure = new Error("export network failure");
  const action = vi
    .fn()
    .mockRejectedValueOnce(challenge())
    .mockRejectedValueOnce(failure);
  const result = reauth.runWithReauth(action);
  const rejected = expect(result).rejects.toBe(failure);
  await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1));
  vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
  await expect(reauth.submit("correct-password")).resolves.toBe(true);
  await rejected;
  expect(reauth.error.value).toBeNull();
});

it("calls a password wrong when the session is still there, and keeps the dialog open", async () => {
  const reauth = useReauthentication();
  const action = vi.fn().mockRejectedValueOnce(challenge());
  let outcome = "waiting";
  void reauth.runWithReauth(action).catch(() => {
    outcome = "rejected";
  });
  await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
  // The server answers a wrong password and an ended session with the same
  // 401, so only the session check tells them apart.
  vi.mocked(authApi.reauthenticate).mockRejectedValueOnce(
    new ApiError(401, { AUTHENTICATION_INVALID: "The password is incorrect." }),
  );
  vi.mocked(authApi.fetchSession).mockResolvedValueOnce({
    adminId: "usr_1",
    email: "a@b.c",
    sessionKind: "browser",
    recentAuthentication: false,
  });

  await expect(reauth.submit("wrong")).resolves.toBe(false);

  expect(reauth.error.value).toBe("The password is incorrect.");
  expect(reauth.isOpen.value).toBe(true);
  expect(outcome).toBe("waiting");
});

it("hands a session that ended back to the waiting action", async () => {
  const reauth = useReauthentication();
  const action = vi.fn().mockRejectedValueOnce(challenge());
  const result = reauth.runWithReauth(action);
  const signedOut = new ApiError(401, { AUTHENTICATION_REQUIRED: "sign in" });
  const rejected = expect(result).rejects.toBe(signedOut);
  await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
  vi.mocked(authApi.reauthenticate).mockRejectedValueOnce(signedOut);
  vi.mocked(authApi.fetchSession).mockRejectedValueOnce(signedOut);
  await expect(reauth.submit("correct-password")).resolves.toBe(false);
  expect(authApi.fetchSession).toHaveBeenLastCalledWith({
    notifyAuthEvents: false,
  });
  // Not a wrong password, and nothing left to confirm.
  expect(reauth.error.value).toBeNull();
  expect(reauth.isOpen.value).toBe(false);
  await rejected;
  expect(action).toHaveBeenCalledTimes(1);
});

it("does not queue a challenge that arrives after cancellation", async () => {
  const reauth = useReauthentication();
  const scope = new AbortController();
  let reject!: (cause: unknown) => void;
  const action = vi.fn(
    () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      }),
  );
  const result = reauth.runWithReauth(action, scope.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  scope.abort();
  reject(challenge());
  await rejected;
  vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
  await reauth.submit("fixture-password");
  expect(action).toHaveBeenCalledTimes(1);
});

it("reports a blocked tab without starting single sign-on", async () => {
  const reauth = useReauthentication();
  const open = vi.spyOn(window, "open").mockReturnValueOnce(null);
  await expect(reauth.confirmWithSso()).resolves.toBe(false);
  expect(open).toHaveBeenCalledWith("about:blank", "_blank");
  expect(reauth.error.value).toContain("Allow new tabs");
  expect(authApi.startSsoReauth).not.toHaveBeenCalled();
  open.mockRestore();
});

it("resumes parked work once the popup confirms the session", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const popup = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(popup as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce(
      "https://idp.example.com/authorize?max_age=0",
    );
    const session = (recentAuthentication: boolean) => ({
      adminId: "usr_1",
      email: "a@b.c",
      sessionKind: "browser" as const,
      recentAuthentication,
      role: "member" as const,
    });
    vi.mocked(authApi.fetchSession)
      .mockResolvedValueOnce(session(false))
      .mockResolvedValueOnce(session(true));
    const action = vi
      .fn()
      .mockRejectedValueOnce(challenge())
      .mockResolvedValueOnce(undefined);
    const result = reauth.runWithReauth(action);
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1));

    const confirmed = reauth.confirmWithSso();
    await vi.advanceTimersByTimeAsync(2500);
    await expect(confirmed).resolves.toBe(true);
    await expect(result).resolves.toBeUndefined();
    expect(popup.location.href).toContain("max_age=0");
    expect(popup.close).toHaveBeenCalled();
    expect(action).toHaveBeenCalledTimes(2);
    open.mockRestore();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps waiting when the provider severs the opener and the tab reads as closed", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const tab = { closed: true, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(tab as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");
    const session = (recentAuthentication: boolean) => ({
      adminId: "usr_1",
      email: "a@b.c",
      sessionKind: "browser" as const,
      recentAuthentication,
    });
    vi.mocked(authApi.fetchSession)
      .mockResolvedValueOnce(session(false))
      .mockResolvedValueOnce(session(false))
      .mockResolvedValueOnce(session(true));
    const confirmed = reauth.confirmWithSso();
    await vi.advanceTimersByTimeAsync(3500);
    await expect(confirmed).resolves.toBe(true);
    expect(reauth.error.value).toBeNull();
    open.mockRestore();
  } finally {
    vi.mocked(authApi.fetchSession).mockReset();
    vi.useRealTimers();
  }
});

it("goes back to polling once a second after a confirmation the session does not show yet", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const tab = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(tab as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");
    // A real request takes time; an instant mock would hide a busy loop
    // behind an endless chain of microtasks.
    vi.mocked(authApi.fetchSession).mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve({
                adminId: "usr_1",
                email: "a@b.c",
                sessionKind: "browser",
                recentAuthentication: false,
              }),
            10,
          ),
        ),
    );

    const confirmed = reauth.confirmWithSso();
    await Promise.resolve();
    const sender = new BroadcastChannel(SSO_REAUTH_CHANNEL);
    sender.postMessage({ ok: true, reason: null });
    sender.close();
    await vi.waitFor(() =>
      expect(authApi.fetchSession).toHaveBeenCalledTimes(1),
    );
    await vi.advanceTimersByTimeAsync(3000);

    expect(authApi.fetchSession).toHaveBeenCalledTimes(3);
    reauth.dismiss();
    await expect(confirmed).resolves.toBe(false);
    open.mockRestore();
  } finally {
    vi.mocked(authApi.fetchSession).mockReset();
    vi.useRealTimers();
  }
});

it.each([
  [
    "the server can't be reached",
    new ApiError(0, { NETWORK_ERROR: "offline" }),
    "Cannot reach the Vault server.",
  ],
  [
    "there were too many tries",
    new ApiError(429, {
      RATE_LIMITED: "Too many attempts. Please try again later.",
    }),
    "Too many attempts. Please try again later.",
  ],
])(
  "says why confirming failed when %s, and keeps the dialog open",
  async (_, failure, message) => {
    const reauth = useReauthentication();
    requestConfirmation();
    vi.mocked(authApi.reauthenticate).mockRejectedValueOnce(failure);
    await expect(reauth.submit("fixture-password")).resolves.toBe(false);
    expect(reauth.error.value).toBe(message);
    expect(reauth.isOpen.value).toBe(true);
  },
);

it("rethrows an error that is not a challenge", async () => {
  const failure = new Error("boom");

  await expect(
    useReauthentication().runWithReauth(() => Promise.reject(failure)),
  ).rejects.toBe(failure);
});

it("refuses work whose signal has already aborted", async () => {
  const reauth = useReauthentication();
  const scope = new AbortController();
  scope.abort();
  const action = vi.fn();
  await expect(
    reauth.runWithReauth(action, scope.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(action).not.toHaveBeenCalled();
});

it("drops a parked action when its signal aborts", async () => {
  const reauth = useReauthentication();
  const scope = new AbortController();
  const action = vi.fn().mockRejectedValueOnce(challenge());
  const result = reauth.runWithReauth(action, scope.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
  scope.abort();
  await rejected;
  vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
  await reauth.submit("fixture-password");
  expect(action).toHaveBeenCalledTimes(1);
});

it("gives up on single sign-on after the timeout", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const popup = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(popup as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");
    vi.mocked(authApi.fetchSession).mockResolvedValue({
      adminId: "usr_1",
      email: "a@b.c",
      sessionKind: "browser",
      recentAuthentication: false,
    });
    const confirmed = reauth.confirmWithSso();
    expect(reauth.confirmingWithSso.value).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 2000);
    await expect(confirmed).resolves.toBe(false);
    expect(reauth.error.value).toContain("timed out");
    expect(popup.close).toHaveBeenCalled();
    open.mockRestore();
  } finally {
    vi.mocked(authApi.fetchSession).mockReset();
    vi.useRealTimers();
  }
});

it("cancels the wait and closes the tab when dismissed during single sign-on", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const tab = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(tab as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");
    const action = vi.fn().mockRejectedValueOnce(challenge());
    const result = reauth.runWithReauth(action);
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    const confirmed = reauth.confirmWithSso();
    await Promise.resolve();

    reauth.dismiss();
    await expect(confirmed).resolves.toBe(false);
    await rejected;

    expect(reauth.isOpen.value).toBe(false);
    expect(tab.close).toHaveBeenCalledTimes(1);
    open.mockRestore();
  } finally {
    vi.mocked(authApi.fetchSession).mockReset();
    vi.useRealTimers();
  }
});

it("surfaces the provider error immediately when the sign-in tab reports a failure", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const tab = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(tab as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");

    const confirmed = reauth.confirmWithSso();
    await Promise.resolve();
    const sender = new BroadcastChannel(SSO_REAUTH_CHANNEL);
    sender.postMessage({ ok: false, reason: "identity_mismatch" });
    sender.close();

    await expect(confirmed).resolves.toBe(false);
    expect(reauth.error.value).toContain("different account");
    open.mockRestore();
  } finally {
    vi.useRealTimers();
  }
});

it("resumes immediately when the sign-in tab broadcasts confirmation", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const tab = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(tab as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");
    vi.mocked(authApi.fetchSession).mockResolvedValueOnce({
      adminId: "usr_1",
      email: "a@b.c",
      sessionKind: "browser",
      recentAuthentication: true,
    });

    const confirmed = reauth.confirmWithSso();
    await Promise.resolve();
    const sender = new BroadcastChannel(SSO_REAUTH_CHANNEL);
    sender.postMessage({ ok: true, reason: null });
    sender.close();

    await expect(confirmed).resolves.toBe(true);
    expect(tab.close).toHaveBeenCalledTimes(1);
    open.mockRestore();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps waiting for single sign-on when one session check fails", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const popup = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(popup as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");
    vi.mocked(authApi.fetchSession)
      .mockRejectedValueOnce(new ApiError(0, { NETWORK_ERROR: "offline" }))
      .mockResolvedValueOnce({
        adminId: "usr_1",
        email: "a@b.c",
        sessionKind: "browser",
        recentAuthentication: true,
      });
    const confirmed = reauth.confirmWithSso();
    await vi.advanceTimersByTimeAsync(2500);
    await expect(confirmed).resolves.toBe(true);
    expect(reauth.error.value).toBeNull();
    open.mockRestore();
  } finally {
    vi.useRealTimers();
  }
});

it("hands a session that ended during the single sign-on wait to the parked action", async () => {
  vi.useFakeTimers();
  try {
    const reauth = useReauthentication();
    const popup = { closed: false, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(popup as unknown as Window);
    vi.mocked(authApi.startSsoReauth).mockResolvedValueOnce("https://idp");
    const signedOut = new ApiError(401, { AUTHENTICATION_REQUIRED: "sign in" });
    const action = vi.fn().mockRejectedValueOnce(challenge());
    const result = reauth.runWithReauth(action);
    const rejected = expect(result).rejects.toBe(signedOut);
    await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
    vi.mocked(authApi.fetchSession).mockRejectedValueOnce(signedOut);

    const confirmed = reauth.confirmWithSso();
    await vi.advanceTimersByTimeAsync(1500);

    expect(reauth.isOpen.value).toBe(false);
    await expect(confirmed).resolves.toBe(false);
    await rejected;
    open.mockRestore();
  } finally {
    vi.useRealTimers();
  }
});

function openPopup() {
  const popup = { closed: false, close: vi.fn(), location: { href: "" } };
  const open = vi
    .spyOn(window, "open")
    .mockReturnValueOnce(popup as unknown as Window);
  onTestFinished(() => open.mockRestore());
  return popup;
}

it("says single sign-on could not start and closes the popup", async () => {
  const reauth = useReauthentication();
  const popup = openPopup();
  vi.mocked(authApi.startSsoReauth).mockRejectedValueOnce(new Error("down"));

  await expect(reauth.confirmWithSso()).resolves.toBe(false);

  expect(reauth.error.value).toContain("Could not start");
  expect(popup.close).toHaveBeenCalledTimes(1);
});

it("hands a session that ended before single sign-on started to the parked action", async () => {
  const reauth = useReauthentication();
  openPopup();
  const signedOut = new ApiError(401, { AUTHENTICATION_REQUIRED: "sign in" });
  let outcome: unknown = "waiting";
  void reauth
    .runWithReauth(vi.fn().mockRejectedValueOnce(challenge()))
    .catch((cause: unknown) => {
      outcome = cause;
    });
  await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
  vi.mocked(authApi.startSsoReauth).mockRejectedValueOnce(signedOut);

  await expect(reauth.confirmWithSso()).resolves.toBe(false);

  expect(reauth.isOpen.value).toBe(false);
  await vi.waitFor(() => expect(outcome).toBe(signedOut));
});

it("cancels a parked action whose signal aborted while it parked", async () => {
  const reauth = useReauthentication();
  const scope = new AbortController();
  const action = vi.fn().mockRejectedValueOnce(challenge());
  const result = reauth.runWithReauth(action, scope.signal, () =>
    scope.abort(),
  );
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
  vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
  await reauth.submit("fixture-password");
  await rejected;
  expect(action).toHaveBeenCalledTimes(1);
});

describe("single sign-on with a popup that closed itself", () => {
  const session = (recentAuthentication: boolean) => ({
    adminId: "usr_1",
    email: "a@b.c",
    sessionKind: "browser" as const,
    recentAuthentication,
  });

  function popupWindow(closed = false) {
    const popup = { closed, close: vi.fn(), location: { href: "" } };
    const open = vi
      .spyOn(window, "open")
      .mockReturnValueOnce(popup as unknown as Window);
    onTestFinished(() => open.mockRestore());
    return popup;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(authApi.startSsoReauth).mockResolvedValue("https://idp");
  });

  afterEach(() => {
    vi.mocked(authApi.fetchSession).mockReset();
    vi.useRealTimers();
  });

  it("leaves a popup that closed on confirming", async () => {
    const popup = popupWindow();
    vi.mocked(authApi.fetchSession).mockImplementationOnce(async () => {
      popup.closed = true;
      return session(true);
    });
    const confirmed = useReauthentication().confirmWithSso();
    await vi.advanceTimersByTimeAsync(1500);
    await expect(confirmed).resolves.toBe(true);
    expect(popup.close).not.toHaveBeenCalled();
  });

  it("leaves a popup that closed just as the wait ran out", async () => {
    const popup = popupWindow();
    vi.mocked(authApi.fetchSession).mockImplementationOnce(async () => {
      vi.setSystemTime(Date.now() + 10 * 60 * 1000);
      popup.closed = true;
      return session(false);
    });
    const reauth = useReauthentication();
    const confirmed = reauth.confirmWithSso();
    await vi.advanceTimersByTimeAsync(1500);
    await expect(confirmed).resolves.toBe(false);
    expect(reauth.error.value).toContain("timed out");
    expect(popup.close).not.toHaveBeenCalled();
  });

  it("leaves a closed popup when single sign-on can't start", async () => {
    const popup = popupWindow(true);
    vi.mocked(authApi.startSsoReauth).mockRejectedValueOnce(new Error("down"));
    await expect(useReauthentication().confirmWithSso()).resolves.toBe(false);
    expect(popup.close).not.toHaveBeenCalled();
  });
});
