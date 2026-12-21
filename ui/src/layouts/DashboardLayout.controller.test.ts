import { nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshPinia } from "~/tests/pinia";
import { useDashboardLayoutController } from "./DashboardLayout.controller";
import * as authApi from "~/services/auth.api";
import { ApiError } from "~/services/http.client";
import { useAuthStore } from "~/stores/auth.store";
import { browserSession } from "~/tests/browser-session";
import { pendingRoute } from "~/navigation/progress";
import type { RouteLocationNormalized } from "vue-router";
import { prefetchRoute } from "~/navigation/prefetch";
import { modalsSuspended } from "~/composable/modal-suspension";
import { mountController } from "~/tests/mount-controller";

const { routerPush, routerReplace, route } = await vi.hoisted(async () => {
  const { reactive } = await import("vue");
  return {
    routerPush: vi.fn(),
    routerReplace: vi.fn(),
    route: reactive({
      path: "/projects/p/billing/e/env_1",
      fullPath: "/projects/p/billing/e/env_1",
    }),
  };
});

vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
}));

vi.mock("~/services/auth.api");
vi.mock("~/navigation/prefetch", () => ({ prefetchRoute: vi.fn() }));

beforeEach(() => {
  freshPinia();
  routerPush.mockReset();
  routerReplace.mockReset();
  route.path = "/projects/p/billing/e/env_1";
  route.fullPath = "/projects/p/billing/e/env_1";
  sessionStorage.clear();
  pendingRoute.value = null;
});

/** Pretends the router is on its way to `path`. */
function headTo(path: string): void {
  pendingRoute.value = { path } as RouteLocationNormalized;
}

async function loginAdmin(): Promise<void> {
  vi.mocked(authApi.login).mockResolvedValueOnce(browserSession());
  await useAuthStore().login("a@b.c", "pw");
}

describe("useDashboardLayoutController", () => {
  it("exposes the signed-in email", async () => {
    await loginAdmin();
    const c = mountController(useDashboardLayoutController).controller;
    expect(c.email.value).toBe("a@b.c");
  });

  function signInMember(roleName = "Member"): void {
    useAuthStore().session = {
      adminId: "usr_2",
      email: "maya@dopbase.com",
      sessionKind: "browser",
      recentAuthentication: false,
      role: "member",
      roleName,
      capabilities: ["tokens.personal"],
    };
  }

  function signInRoot(): void {
    useAuthStore().session = {
      adminId: "usr_1",
      email: "root@dopbase.com",
      sessionKind: "browser",
      recentAuthentication: false,
      role: "root",
    };
  }

  it("shows a member only the sections their capabilities open", () => {
    signInMember();
    const c = mountController(useDashboardLayoutController).controller;

    expect(c.sections.value.map((section) => section.label)).toEqual([
      "Workspace",
      "Integrations",
      "Instance",
    ]);
  });

  it("names the role the session gives", () => {
    signInMember("Billing auditor");
    const c = mountController(useDashboardLayoutController).controller;

    expect(c.roleName.value).toBe("Billing auditor");
  });

  it("offers personal tokens to a member who may hold them", () => {
    signInMember();
    const c = mountController(useDashboardLayoutController).controller;

    expect(c.showPersonalTokens.value).toBe(true);
  });

  it("names the built-in role when the session has no role name", () => {
    signInRoot();
    const c = mountController(useDashboardLayoutController).controller;

    expect(c.roleName.value).toBe("Root Administrator");
  });

  it("offers root no personal tokens, though root can do everything else", () => {
    signInRoot();
    const c = mountController(useDashboardLayoutController).controller;

    expect(c.showPersonalTokens.value).toBe(false);
  });

  describe("Dopbase Cloud link", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function onHost(hostname: string): void {
      vi.stubGlobal("location", { ...window.location, hostname });
    }

    it("links root on a Cloud workspace to the Cloud console", () => {
      onHost("acme.dopbase.dev");
      signInRoot();
      const c = mountController(useDashboardLayoutController).controller;

      expect(c.cloudConsoleUrl.value).toBe("https://cloud.dopbase.com");
    });

    it("gives root on a self-hosted server no Cloud link", () => {
      onHost("vault.acme.com");
      signInRoot();
      const c = mountController(useDashboardLayoutController).controller;

      expect(c.cloudConsoleUrl.value).toBeNull();
    });

    it("gives anyone but root no Cloud link, even on Cloud", () => {
      onHost("acme.dopbase.dev");
      signInMember();
      const c = mountController(useDashboardLayoutController).controller;

      expect(c.cloudConsoleUrl.value).toBeNull();
    });
  });

  it("shows root every section", () => {
    signInRoot();
    const c = mountController(useDashboardLayoutController).controller;

    expect(c.sections.value.map((section) => section.label)).toEqual([
      "Workspace",
      "Access",
      "Integrations",
      "Instance",
    ]);
  });

  it("highlights the sidebar item for the current path", async () => {
    const c = mountController(useDashboardLayoutController).controller;
    expect(c.activePage.value).toBe("projects");

    route.path = "/status";
    await nextTick();
    expect(c.activePage.value).toBe("status");

    route.path = "/account";
    await nextTick();
    expect(c.activePage.value).toBeNull();
  });

  it("marks the sidebar item a click is loading", async () => {
    const c = mountController(useDashboardLayoutController).controller;
    expect(c.pendingPage.value).toBeNull();

    headTo("/users/usr_1");
    await nextTick();
    expect(c.pendingPage.value).toBe("users");

    pendingRoute.value = null;
    await nextTick();
    expect(c.pendingPage.value).toBeNull();
  });

  it("names no one while there is no session", () => {
    const c = mountController(useDashboardLayoutController).controller;
    expect(c.email.value).toBe("");
    expect(c.roleName.value).toBe("");
  });

  it("lets other dialogs show again once the layout closes", () => {
    useAuthStore().sessionExpired = true;
    const { unmount } = mountController(() => useDashboardLayoutController());
    expect(modalsSuspended.value).toBe(true);

    unmount();
    expect(modalsSuspended.value).toBe(false);
  });

  it("starts loading the page a sidebar link points at", () => {
    const c = mountController(useDashboardLayoutController).controller;
    c.prefetch("users");

    expect(prefetchRoute).toHaveBeenCalledWith(
      expect.objectContaining({ push: routerPush }),
      { name: "users" },
    );
  });

  it("marks nothing for a move within the open page or off the sidebar", async () => {
    const c = mountController(useDashboardLayoutController).controller;
    headTo("/projects/billing/prod/secrets");
    await nextTick();
    expect(c.pendingPage.value).toBeNull();

    headTo("/account");
    await nextTick();
    expect(c.pendingPage.value).toBeNull();
  });

  /** A logout the test finishes by calling the returned function. */
  function holdLogout(): () => void {
    let finish!: () => void;
    vi.mocked(authApi.logout).mockReturnValueOnce(
      new Promise<void>((resolve) => (finish = resolve)),
    );
    return () => finish();
  }

  it("says it's logging out until the server answers", async () => {
    await loginAdmin();
    const finish = holdLogout();
    const c = mountController(useDashboardLayoutController).controller;

    const pending = c.logout();
    expect(c.loggingOut.value).toBe(true);
    finish();
    await pending;
    expect(c.loggingOut.value).toBe(false);
  });

  it("routes to the login screen after logging out", async () => {
    await loginAdmin();
    vi.mocked(authApi.logout).mockResolvedValueOnce(undefined);
    const c = mountController(useDashboardLayoutController).controller;

    await c.logout();
    expect(routerPush).toHaveBeenCalledWith({ name: "login" });
  });

  it("sends one logout while one is already running", async () => {
    await loginAdmin();
    const finish = holdLogout();
    const c = mountController(useDashboardLayoutController).controller;

    const first = c.logout();
    const second = c.logout();
    finish();
    await Promise.all([first, second]);
    expect(authApi.logout).toHaveBeenCalledTimes(1);
  });

  it("still routes to login when the logout API fails", async () => {
    await loginAdmin();
    vi.mocked(authApi.logout).mockRejectedValueOnce(
      new ApiError(403, {
        AUTHORIZATION_DENIED: "A valid CSRF token is required.",
      }),
    );
    const c = mountController(useDashboardLayoutController).controller;
    await expect(c.logout()).resolves.toBeUndefined();
    expect(routerPush).toHaveBeenCalledWith({ name: "login" });
    const store = useAuthStore();
    expect(store.session).toBeNull();
    expect(store.csrfToken).toBeNull();
  });

  it("returns to the interrupted page after signing in again", async () => {
    const c = mountController(useDashboardLayoutController).controller;

    await c.signInAgain();

    expect(routerReplace).toHaveBeenCalledWith({
      name: "login",
      query: { redirect: "/projects/p/billing/e/env_1" },
    });
  });

  it("closes the navigation sheet when the route changes", async () => {
    const c = mountController(useDashboardLayoutController).controller;
    c.navOpen.value = true;

    route.fullPath = "/backups";
    await nextTick();

    expect(c.navOpen.value).toBe(false);
  });
});
