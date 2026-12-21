import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshPinia } from "~/tests/pinia";
import { nextTick } from "vue";
import { useAccountController } from "./Account.controller";
import * as authApi from "~/services/auth.api";
import * as accessApi from "~/services/access.api";
import { ApiError } from "~/services/http.client";
import { useAuthStore } from "~/stores/auth.store";
import { useReauthentication } from "~/composable/reauthentication";
import { browserSession, browserSessionInfo } from "~/tests/browser-session";
import { mountController } from "~/tests/mount-controller";
import { accessFixture, settle, signInAs } from "~/tests/people";

const { routerPush, routerReplace, route } = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  route: { name: "account" as string | undefined, query: {} },
}));

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
  useRoute: () => route,
}));

vi.mock("~/services/auth.api");
vi.mock("~/services/access.api");

/** maya with personal tokens that reach data, or read the audit log. */
function signInWithTokens(tokenScope: "data" | "audit"): void {
  signInAs(["tokens.personal"], { adminId: "usr_maya", role: "member" });
  useAuthStore().session!.tokenScope = tokenScope;
}

function signIn(store: ReturnType<typeof useAuthStore>): Promise<void> {
  vi.mocked(authApi.login).mockResolvedValueOnce(browserSession());
  return store.login("a@b.c", "oldpassword1");
}

beforeEach(() => {
  freshPinia();
  vi.clearAllMocks();
  route.name = "account";
  // The confirmation dialog's state outlives a test.
  useReauthentication().dismiss();
});

function challenge(): ApiError {
  return new ApiError(403, {
    RECENT_AUTHENTICATION_REQUIRED: "Confirm the password.",
  });
}

/** A signed-in account with no password yet, filling in the form. */
async function settingFirstPassword() {
  await signIn(useAuthStore());
  useAuthStore().session = { ...useAuthStore().session!, hasPassword: false };
  const c = mountController(useAccountController).controller;
  c.newPassword.value = "brandnewpassword";
  c.confirmPassword.value = "brandnewpassword";
  return c;
}

describe("useAccountController", () => {
  it("refuses a new password that is too short", async () => {
    await signIn(useAuthStore());
    const c = mountController(useAccountController).controller;
    c.currentPassword.value = "oldpassword1";
    c.newPassword.value = "short";
    c.confirmPassword.value = "short";
    await c.submit();
    expect(c.fieldErrors.value.newPassword).toContain("at least");
    expect(authApi.changePassword).not.toHaveBeenCalled();
  });

  it("refuses a confirmation that doesn't match", async () => {
    await signIn(useAuthStore());
    const c = mountController(useAccountController).controller;
    c.currentPassword.value = "oldpassword1";
    c.newPassword.value = "brandnewpassword";
    c.confirmPassword.value = "brandnewpasswort";
    await c.submit();
    expect(c.fieldErrors.value.confirmPassword).toBe("Passwords do not match.");
    expect(authApi.changePassword).not.toHaveBeenCalled();
  });

  it("rotates the password and routes back to login", async () => {
    await signIn(useAuthStore());
    vi.mocked(authApi.changePassword).mockResolvedValueOnce();
    const c = mountController(useAccountController).controller;
    c.currentPassword.value = "oldpassword1";
    c.newPassword.value = "brandnewpassword";
    c.confirmPassword.value = "brandnewpassword";
    await c.submit();
    expect(authApi.changePassword).toHaveBeenCalledWith(
      "oldpassword1",
      "brandnewpassword",
    );
    expect(routerPush).toHaveBeenCalledWith({
      name: "login",
      query: { notice: "password-changed" },
    });
    const store = useAuthStore();
    expect(store.isAuthenticated).toBe(false);
  });

  it("maps 401 to the current-password field", async () => {
    await signIn(useAuthStore());
    vi.mocked(authApi.changePassword).mockRejectedValueOnce(
      new ApiError(401, { AUTHENTICATION_INVALID: "wrong" }),
    );
    // The session is still there, so the password was wrong.
    vi.mocked(authApi.fetchSession).mockResolvedValueOnce(browserSessionInfo());
    const c = mountController(useAccountController).controller;
    c.currentPassword.value = "wrongpassword";
    c.newPassword.value = "brandnewpassword";
    c.confirmPassword.value = "brandnewpassword";
    await c.submit();
    expect(c.fieldErrors.value.currentPassword).toBe(
      "The current password is incorrect.",
    );
    expect(c.submitting.value).toBe(false);
  });

  it("leaves a 401 from an ended session to the session-expired dialog", async () => {
    await signIn(useAuthStore());
    const signedOut = new ApiError(401, { AUTHENTICATION_INVALID: "expired" });
    vi.mocked(authApi.changePassword).mockRejectedValueOnce(signedOut);
    vi.mocked(authApi.fetchSession).mockRejectedValueOnce(signedOut);
    const c = mountController(useAccountController).controller;
    c.currentPassword.value = "oldpassword1";
    c.newPassword.value = "brandnewpassword";
    c.confirmPassword.value = "brandnewpassword";
    await c.submit();
    // Checked loudly, so the global "Session expired" handling runs.
    expect(authApi.fetchSession).toHaveBeenLastCalledWith({});
    expect(c.fieldErrors.value.currentPassword).toBeUndefined();
    expect(c.formError.value).toBeNull();
    expect(c.submitting.value).toBe(false);
  });

  it("says when there were too many tries", async () => {
    await signIn(useAuthStore());
    vi.mocked(authApi.changePassword).mockRejectedValueOnce(
      new ApiError(429, { RATE_LIMITED: "Too many attempts." }),
    );
    const c = mountController(useAccountController).controller;
    c.currentPassword.value = "wrongpassword";
    c.newPassword.value = "brandnewpassword";
    c.confirmPassword.value = "brandnewpassword";
    await c.submit();
    expect(c.formError.value).toBe(
      "Too many tries. Wait a few minutes, then try again.",
    );
  });

  it("asks to confirm before setting a first password, then saves it", async () => {
    const c = await settingFirstPassword();
    vi.mocked(authApi.changePassword)
      .mockRejectedValueOnce(challenge())
      .mockResolvedValueOnce();
    const reauth = useReauthentication();

    const saved = c.submit();
    // The request skips the global auth events, so the page opens the dialog.
    await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
    expect(reauth.reason.value).toBe(
      "Confirm it's you before setting a password.",
    );
    expect(c.submitting.value).toBe(true);

    vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
    await reauth.submit("fixture-password");
    await saved;

    expect(authApi.changePassword).toHaveBeenCalledTimes(2);
    expect(routerPush).toHaveBeenCalledWith({
      name: "login",
      query: { notice: "password-changed" },
    });
    expect(c.submitting.value).toBe(false);
  });

  it("shows why a first password was not saved after confirming", async () => {
    const c = await settingFirstPassword();
    vi.mocked(authApi.changePassword)
      .mockRejectedValueOnce(challenge())
      .mockRejectedValueOnce(new ApiError(500, { INTERNAL_ERROR: "down" }));
    const reauth = useReauthentication();

    const saved = c.submit();
    await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
    vi.mocked(authApi.reauthenticate).mockResolvedValueOnce();
    await reauth.submit("fixture-password");
    await saved;

    expect(c.formError.value).toBe("The password could not be set. Try again.");
    expect(c.submitting.value).toBe(false);
    expect(routerPush).not.toHaveBeenCalled();
  });

  it("stops waiting when the confirmation is cancelled", async () => {
    const c = await settingFirstPassword();
    vi.mocked(authApi.changePassword).mockRejectedValueOnce(challenge());
    const reauth = useReauthentication();

    const saved = c.submit();
    await vi.waitFor(() => expect(reauth.isOpen.value).toBe(true));
    reauth.dismiss();
    await saved;

    expect(c.submitting.value).toBe(false);
    expect(c.formError.value).toBeNull();
  });

  it("puts a 401 on the form when no current-password field is shown", async () => {
    const c = await settingFirstPassword();
    vi.mocked(authApi.changePassword).mockRejectedValueOnce(
      new ApiError(401, { AUTHENTICATION_INVALID: "wrong" }),
    );
    vi.mocked(authApi.fetchSession).mockResolvedValueOnce({
      ...browserSessionInfo(),
      hasPassword: false,
    });
    await c.submit();
    expect(c.fieldErrors.value.currentPassword).toBeUndefined();
    expect(c.formError.value).toBe("The password could not be set. Try again.");
  });

  it("names an admin's role Administrator", () => {
    signInAs([], { role: "admin" });
    const c = mountController(useAccountController).controller;

    expect(c.formattedRole.value).toBe("Administrator");
  });

  it("names root's role Root Administrator", () => {
    signInAs([], { role: "root" });
    const c = mountController(useAccountController).controller;

    expect(c.formattedRole.value).toBe("Root Administrator");
  });

  describe("with the clock fixed", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-28T10:00:00Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("says how long ago you last signed in", () => {
      signInAs([]);
      useAuthStore().session!.lastLoginAt = "2026-11-28T09:59:00Z";
      const c = mountController(useAccountController).controller;

      expect(c.formattedLastLogin.value).toBe("1m ago");
    });
  });

  it("sets a first password without asking for a current one", async () => {
    await signIn(useAuthStore());
    useAuthStore().session = {
      ...useAuthStore().session!,
      hasPassword: false,
    };
    vi.mocked(authApi.changePassword).mockResolvedValueOnce();
    const c = mountController(useAccountController).controller;
    expect(c.needsCurrentPassword.value).toBe(false);
    c.newPassword.value = "brandnewpassword";
    c.confirmPassword.value = "brandnewpassword";
    await c.submit();
    expect(c.fieldErrors.value.currentPassword).toBeUndefined();
    expect(authApi.changePassword).toHaveBeenCalledWith("", "brandnewpassword");
  });

  it("opens the password dialog with an empty form", async () => {
    await signIn(useAuthStore());
    const c = mountController(useAccountController).controller;
    c.newPassword.value = "leftover";
    c.fieldErrors.value = { newPassword: "Too short." };

    c.openPassword();

    expect(c.passwordOpen.value).toBe(true);
    expect(c.newPassword.value).toBe("");
    expect(c.fieldErrors.value).toEqual({});
  });

  it("shows Profile and Personal tokens for roles whose tokens reach data", () => {
    signInWithTokens("data");
    const c = mountController(useAccountController).controller;

    expect(c.tabs.value.map(({ key, to }) => ({ key, to }))).toEqual([
      { key: "profile", to: { name: "account" } },
      { key: "tokens", to: { name: "account-tokens" } },
    ]);
  });

  it("names personal tokens in the subtitle for roles whose tokens reach data", () => {
    signInWithTokens("data");
    const c = mountController(useAccountController).controller;

    expect(c.subtitle.value).toBe("Your profile, sign-in and personal tokens.");
  });

  it("doesn't point a member at AI agents", () => {
    signInWithTokens("data");
    const c = mountController(useAccountController).controller;

    expect(c.showsAgentNote.value).toBe(false);
  });

  it("shows Audit tokens in place of Personal tokens for audit roles", () => {
    signInWithTokens("audit");
    route.name = "account-audit-tokens";
    const c = mountController(useAccountController).controller;

    expect(c.tabs.value.map((tab) => tab.label)).toEqual([
      "Profile & sign-in",
      "Audit tokens",
    ]);
    expect(c.activeTab.value).toBe("audit-tokens");
    expect(routerReplace).not.toHaveBeenCalled();
  });

  it("moves a personal tokens address to Audit tokens for audit roles", () => {
    signInWithTokens("audit");
    route.name = "account-tokens";
    mountController(useAccountController);

    expect(routerReplace).toHaveBeenCalledWith({
      name: "account-audit-tokens",
    });
  });

  it("gives root only the profile tab", () => {
    signInAs(["tokens.personal"], { role: "root" });
    const c = mountController(useAccountController).controller;

    expect(c.tabs.value.map((tab) => tab.key)).toEqual(["profile"]);
  });

  it("gives a role without personal tokens only the profile tab", () => {
    signInAs([], { adminId: "usr_maya", role: "member" });
    const c = mountController(useAccountController).controller;

    expect(c.tabs.value.map((tab) => tab.key)).toEqual(["profile"]);
  });

  it("moves a tokens address to the profile for an account without tokens", async () => {
    signInAs([], { role: "root" });
    route.name = "account-tokens";
    const c = mountController(useAccountController).controller;
    await nextTick();

    expect(c.activeTab.value).toBe("profile");
    expect(routerReplace).toHaveBeenCalledWith({ name: "account" });
  });

  it("names only the profile in the subtitle for an account without tokens", () => {
    signInAs([], { role: "root" });
    const c = mountController(useAccountController).controller;

    expect(c.subtitle.value).toBe("Your profile and sign-in.");
  });

  it("points root at AI agents for its scripts", () => {
    signInAs([], { role: "root" });
    const c = mountController(useAccountController).controller;

    expect(c.showsAgentNote.value).toBe(true);
  });

  it("lists the groups you belong to", async () => {
    signInWithTokens("data");
    vi.mocked(accessApi.fetchUserAccess).mockResolvedValue(
      accessFixture({ groups: [{ id: "grp_backend", name: "Backend" }] }),
    );
    const { controller } = mountController(useAccountController);
    await settle();

    expect(accessApi.fetchUserAccess).toHaveBeenCalledWith(
      "me",
      expect.any(AbortSignal),
    );
    expect(controller.groups.value).toEqual([
      { id: "grp_backend", name: "Backend" },
    ]);
  });

  it("keeps the group names unlinked without users.view", () => {
    signInWithTokens("data");
    const c = mountController(useAccountController).controller;

    expect(c.canOpenGroups.value).toBe(false);
  });

  it("links the group names for someone with users.view while RBAC is on", () => {
    signInAs(["users.view"]);
    useAuthStore().session!.features = ["rbac"];
    const c = mountController(useAccountController).controller;

    expect(c.canOpenGroups.value).toBe(true);
  });

  it("leaves groups out when your access can't be read", async () => {
    signInWithTokens("data");
    vi.mocked(accessApi.fetchUserAccess).mockRejectedValue(new Error("down"));
    const { controller } = mountController(useAccountController);
    await settle();

    expect(controller.groups.value).toBeNull();
  });
});

describe("useAccountController edges", () => {
  /** A signed-in account with a password, filling in a valid form. */
  async function changing() {
    await signIn(useAuthStore());
    const c = mountController(useAccountController).controller;
    c.currentPassword.value = "oldpassword1";
    c.newPassword.value = "brandnewpassword";
    c.confirmPassword.value = "brandnewpassword";
    return c;
  }

  it("shows no last sign-in for a first login", async () => {
    vi.mocked(authApi.login).mockResolvedValueOnce(
      browserSession({ lastLoginAt: null }),
    );
    await useAuthStore().login("a@b.c", "oldpassword1");

    const c = mountController(useAccountController).controller;

    expect(c.formattedLastLogin.value).toBeNull();
    expect(c.fullLastLogin.value).toBe("");
  });

  it("names audit tokens in the subtitle for audit roles", () => {
    signInWithTokens("audit");
    const c = mountController(useAccountController).controller;
    expect(c.subtitle.value).toBe("Your profile, sign-in and audit tokens.");
  });

  it("refuses a new password that is too long", async () => {
    const c = await changing();
    c.newPassword.value = "x".repeat(129);
    c.confirmPassword.value = c.newPassword.value;
    await c.submit();
    expect(c.fieldErrors.value.newPassword).toContain("at most");
  });

  it.each([
    [new ApiError(400, { REQUEST_INVALID: "bad" }), "newPassword"],
    [new ApiError(400, { PASSWORD_TOO_SHORT: "short" }), "newPassword"],
    [new ApiError(400, { PASSWORD_TOO_LONG: "long" }), "newPassword"],
  ] as const)("puts %s on the new password", async (error, field) => {
    const c = await changing();
    vi.mocked(authApi.changePassword).mockRejectedValueOnce(error);
    await c.submit();
    expect(c.fieldErrors.value[field]).toBe("Use 12–128 characters.");
  });

  it.each([
    [
      new ApiError(0, { NETWORK: "offline" }),
      "Cannot reach the Vault server. Try again.",
    ],
    [
      new ApiError(500, { INTERNAL_ERROR: "down" }),
      "The password could not be changed. Try again.",
    ],
    [new Error("boom"), "The password could not be changed. Try again."],
  ])("reports %s on the form", async (error, message) => {
    const c = await changing();
    vi.mocked(authApi.changePassword).mockRejectedValueOnce(error);
    await c.submit();
    expect(c.formError.value).toBe(message);
  });
});
