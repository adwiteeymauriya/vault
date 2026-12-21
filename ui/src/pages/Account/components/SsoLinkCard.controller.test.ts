import { beforeEach, describe, expect, it, vi } from "vitest";
import { freshPinia } from "~/tests/pinia";
import { useSsoLinkCardController } from "./SsoLinkCard.controller";
import * as authApi from "~/services/auth.api";
import { ApiError } from "~/services/http.client";
import { mountController } from "~/tests/mount-controller";
import { signInAs } from "~/tests/people";
import { useAuthStore } from "~/stores/auth.store";

const { query, routerReplace } = vi.hoisted(() => ({
  query: { value: {} as Record<string, string> },
  routerReplace: vi.fn(),
}));

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: query.value }),
  useRouter: () => ({ replace: routerReplace }),
}));

vi.mock("~/services/auth.api");

const unlinked: authApi.SsoIdentity = {
  available: true,
  providerName: "Acme SSO",
  linked: false,
  emailAtLink: null,
  linkedAt: null,
};

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

beforeEach(() => {
  freshPinia();
  vi.clearAllMocks();
  query.value = {};
});

describe("useSsoLinkCardController", () => {
  it("stays hidden when single sign-on is off and nothing is linked", async () => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValueOnce({
      ...unlinked,
      available: false,
    });
    const { controller } = mountController(useSsoLinkCardController);
    await settle();
    expect(controller.visible.value).toBe(false);
  });

  it("says the sign-on is linked when the provider sends you back", async () => {
    query.value = { sso: "linked" };
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValueOnce({
      ...unlinked,
      linked: true,
    });
    const { controller } = mountController(useSsoLinkCardController);
    await settle();

    expect(controller.notice.value).toEqual(expect.stringMatching(/is linked/));
  });

  it("clears the provider's answer from the address", async () => {
    query.value = { sso: "linked" };
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValueOnce(unlinked);
    mountController(useSsoLinkCardController);
    await settle();

    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
  });

  it("says why the provider refused the link", async () => {
    query.value = { sso_error: "identity_taken" };
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValueOnce(unlinked);
    const { controller } = mountController(useSsoLinkCardController);
    await settle();

    expect(controller.error.value).toContain("another Vault account");
  });

  it("explains a link that cannot start", async () => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValueOnce(unlinked);
    vi.mocked(authApi.startSsoLink).mockRejectedValueOnce(
      new ApiError(404, {
        SSO_NOT_CONFIGURED: "Single sign-on is not enabled.",
      }),
    );
    const { controller } = mountController(useSsoLinkCardController);
    await settle();
    expect(controller.visible.value).toBe(true);
    await controller.link();
    expect(controller.error.value).toBe("Single sign-on is not enabled.");
    expect(controller.linking.value).toBe(false);
  });

  it("lets a linked account with a password unlink", async () => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValue({
      ...unlinked,
      linked: true,
    });
    const { controller } = mountController(useSsoLinkCardController);
    await settle();

    expect(controller.canUnlink.value).toBe(true);
  });

  it("won't unlink the only way into an account with no password", async () => {
    signInAs([], { role: "member" });
    useAuthStore().session!.hasPassword = false;
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValue({
      ...unlinked,
      linked: true,
    });
    const { controller } = mountController(useSsoLinkCardController);
    await settle();

    expect(controller.canUnlink.value).toBe(false);
  });

  it("says the sign-on is unlinked once it is", async () => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValue({
      ...unlinked,
      linked: true,
    });
    vi.mocked(authApi.unlinkSso).mockResolvedValueOnce();
    const { controller } = mountController(useSsoLinkCardController);
    await settle();

    await controller.unlink();

    expect(controller.notice.value).toEqual(
      expect.stringMatching(/is unlinked/),
    );
  });

  it("reads the link again on load", async () => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValue(unlinked);
    const { controller } = mountController(useSsoLinkCardController);
    await settle();
    await controller.load();
    expect(authApi.fetchSsoIdentity).toHaveBeenCalledTimes(2);
  });

  it("stops linking quietly when the confirmation is cancelled", async () => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValueOnce(unlinked);
    vi.mocked(authApi.startSsoLink).mockRejectedValueOnce(
      new DOMException("cancelled", "AbortError"),
    );
    const { controller } = mountController(useSsoLinkCardController);
    await settle();
    await controller.link();
    expect(controller.error.value).toBeNull();
    expect(controller.linking.value).toBe(false);
  });

  it.each([
    [
      "the server's reason",
      new ApiError(409, { SSO_LAST_SIGN_IN: "Set a password first." }),
      "Set a password first.",
    ],
    ["a retry hint", new Error("offline"), "Could not unlink. Try again."],
  ])("says why unlinking failed with %s", async (_case, failure, message) => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValue({
      ...unlinked,
      linked: true,
    });
    vi.mocked(authApi.unlinkSso).mockRejectedValueOnce(failure);
    const { controller } = mountController(useSsoLinkCardController);
    await settle();

    await controller.unlink();

    expect(controller.error.value).toBe(message);
  });

  it("says nothing when unlinking is cancelled", async () => {
    vi.mocked(authApi.fetchSsoIdentity).mockResolvedValue({
      ...unlinked,
      linked: true,
    });
    vi.mocked(authApi.unlinkSso).mockRejectedValueOnce(
      new DOMException("cancelled", "AbortError"),
    );
    const { controller } = mountController(useSsoLinkCardController);
    await settle();

    await controller.unlink();

    expect(controller.error.value).toBeNull();
    expect(controller.unlinking.value).toBe(false);
  });
});
