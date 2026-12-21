import { createApp, nextTick } from "vue";
import { createPinia, getActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import ReauthModal from "./ReauthModal.vue";
import { useAuthStore } from "~/stores/auth.store";
import * as authApi from "~/services/auth.api";
import { ApiError } from "~/services/http.client";
import {
  requestConfirmation,
  useReauthentication,
} from "~/composable/reauthentication";

vi.mock("~/services/auth.api");

let app: ReturnType<typeof createApp> | null = null;

function mountModal(): void {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(ReauthModal);
  app.use(createPinia());
  app.mount(host);
}

/** Mounts on the test's own Pinia, so the session it sets reaches the modal. */
function mountSignedIn(confirmation: {
  passwordConfirmation?: boolean;
  ssoConfirmation?: string;
}): void {
  useAuthStore().session = {
    adminId: "usr_maya",
    email: "maya@dopbase.com",
    sessionKind: "browser",
    recentAuthentication: false,
    role: "member",
    capabilities: [],
    ...confirmation,
  };
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(ReauthModal);
  app.use(getActivePinia()!);
  app.mount(host);
}

function passwordInput(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('input[name="password"]');
}

async function type(value: string): Promise<void> {
  const input = passwordInput()!;
  input.value = value;
  input.dispatchEvent(new Event("input"));
  await nextTick();
}

function button(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === label,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  useReauthentication().dismiss();
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

describe("ReauthModal", () => {
  it("explains why it asks, in the caller's words or the default", async () => {
    mountModal();
    requestConfirmation("Confirm it's you before signing in this terminal.");
    await nextTick();
    expect(document.body.textContent).toContain(
      "before signing in this terminal",
    );

    useReauthentication().dismiss();
    requestConfirmation();
    await nextTick();
    expect(document.body.textContent).toContain(
      "This action exposes secret material",
    );
  });

  it("forgets a typed password when the dialog closes", async () => {
    mountModal();
    requestConfirmation();
    await nextTick();
    await type("typed-but-cancelled");
    expect(button("Confirm")?.disabled).toBe(false);

    button("Cancel")?.click();
    await nextTick();
    requestConfirmation();
    await nextTick();
    expect(passwordInput()?.value).toBe("");
    expect(button("Confirm")?.disabled).toBe(true);
  });

  it("offers only single sign-on to an account without a password", async () => {
    mountSignedIn({ passwordConfirmation: false, ssoConfirmation: "Okta" });
    requestConfirmation();
    await nextTick();

    expect(passwordInput()).toBeNull();
    expect(document.querySelector('[data-testid="reauth-sso"]')).not.toBeNull();
  });

  it("says when the single sign-on tab was blocked", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    mountSignedIn({ passwordConfirmation: false, ssoConfirmation: "Okta" });
    requestConfirmation();
    await nextTick();

    document
      .querySelector<HTMLButtonElement>('[data-testid="reauth-sso"]')!
      .click();
    await nextTick();
    await nextTick();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Allow new tabs",
    );
  });

  it("says when there's no way to confirm", async () => {
    mountSignedIn({ passwordConfirmation: false });
    requestConfirmation();
    await nextTick();

    expect(document.body.textContent).toContain(
      "no password and no single sign-on link",
    );
  });

  it("says when the password is wrong, and stays open", async () => {
    vi.mocked(authApi.reauthenticate).mockRejectedValue(
      new ApiError(401, {
        AUTHENTICATION_INVALID: "The password is incorrect.",
      }),
    );
    mountSignedIn({ ssoConfirmation: "Okta" });
    requestConfirmation();
    await nextTick();

    await type("wrong");
    document.querySelector("form")!.dispatchEvent(new Event("submit"));
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    expect(useReauthentication().isOpen.value).toBe(true);
    expect(document.body.textContent).toContain("The password is incorrect.");
  });

  it("doesn't call the password wrong when the server can't be reached", async () => {
    vi.mocked(authApi.reauthenticate).mockRejectedValue(new ApiError(0, {}));
    mountSignedIn({});
    requestConfirmation();
    await nextTick();

    await type("right");
    document.querySelector("form")!.dispatchEvent(new Event("submit"));
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
    const alert = document.querySelector('[role="alert"]')?.textContent;
    expect(alert).toContain("Cannot reach the Vault server.");
    expect(alert).not.toContain("incorrect");
  });
  it("keeps Cancel enabled while single sign-on runs in the new tab", async () => {
    const tab = { closed: false, close: vi.fn(), location: { href: "" } };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    let fail!: (error: unknown) => void;
    vi.mocked(authApi.startSsoReauth).mockReturnValueOnce(
      new Promise((_, reject) => (fail = reject)),
    );
    mountSignedIn({ passwordConfirmation: false, ssoConfirmation: "Okta" });
    requestConfirmation();
    await nextTick();
    document
      .querySelector<HTMLButtonElement>('[data-testid="reauth-sso"]')!
      .click();
    await nextTick();
    expect(document.body.textContent).toContain(
      "Finish signing in in the tab that opened.",
    );
    expect(button("Cancel")?.disabled).toBe(false);
    fail(new Error("down"));
    await new Promise((resolve) => setTimeout(resolve));
  });
});
