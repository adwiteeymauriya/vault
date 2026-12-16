/* eslint-disable vue/one-component-per-file */
import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import DashboardLayout from "./DashboardLayout.vue";

const { controller } = await vi.hoisted(async () => {
  const { ref } = await import("vue");
  return {
    controller: {
      email: ref("admin@dopbase.com"),
      roleName: ref("Admin"),
      sections: ref([
        {
          label: "Workspace",
          items: [
            { name: "projects", label: "Projects" },
            { name: "audit", label: "Audit log" },
          ],
        },
        { label: "Instance", items: [{ name: "status", label: "Status" }] },
      ]),
      activePage: ref("projects"),
      pendingPage: ref<string | null>(null),
      prefetch: vi.fn(),
      showPersonalTokens: ref(true),
      cloudConsoleUrl: ref<string | null>(null),
      loggingOut: ref(false),
      sessionExpired: ref(false),
      navOpen: ref(false),
      logout: vi.fn(async () => undefined),
      signInAgain: vi.fn(async () => undefined),
    },
  };
});

vi.mock("./DashboardLayout.controller", () => ({
  useDashboardLayoutController: () => controller,
}));

vi.mock("~/components/app/ReauthModal.vue", () => ({
  default: defineComponent({ render: () => null }),
}));

let app: ReturnType<typeof createApp> | null = null;

afterEach(() => {
  app?.unmount();
  app = null;
  controller.sessionExpired.value = false;
  controller.navOpen.value = false;
  controller.showPersonalTokens.value = true;
  controller.cloudConsoleUrl.value = null;
  controller.logout.mockClear();
  controller.pendingPage.value = null;
  controller.prefetch.mockClear();
  controller.signInAgain.mockReset();
  document.body.innerHTML = "";
});

function mountLayout(): void {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({ render: () => h(DashboardLayout) });
  app.component(
    "RouterLink",
    defineComponent({
      props: { to: { type: [String, Object], required: true } },
      setup(props, { slots }) {
        return () =>
          h("a", { "data-to": JSON.stringify(props.to) }, slots.default?.());
      },
    }),
  );
  app.mount(host);
}

describe("DashboardLayout", () => {
  it("asks the user to sign in again when the session expires", async () => {
    mountLayout();

    expect(
      document.body.querySelector(
        '[role="dialog"][aria-label="Session expired"]',
      ),
    ).toBeNull();

    controller.sessionExpired.value = true;
    await nextTick();

    const dialog = document.body.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Session expired"]',
    );
    expect(dialog).not.toBeNull();
    dialog!.querySelector<HTMLButtonElement>("button")!.click();
    expect(controller.signInAgain).toHaveBeenCalledTimes(1);
  });

  const sheet = () =>
    document.body.querySelector<HTMLElement>(
      '[role="dialog"][aria-label="Dopbase"]',
    );

  it("opens the navigation in a sheet from the top bar menu", async () => {
    mountLayout();
    expect(sheet()).toBeNull();

    document.body
      .querySelector<HTMLButtonElement>('[data-testid="nav-open"]')
      ?.click();
    await nextTick();

    expect(sheet()).not.toBeNull();
    expect(sheet()!.querySelector("nav")).not.toBeNull();
  });

  it("closes the navigation sheet", async () => {
    controller.navOpen.value = true;
    mountLayout();
    await nextTick();

    sheet()
      ?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')
      ?.click();
    await nextTick();
    expect(controller.navOpen.value).toBe(false);
  });

  it("groups the sidebar into the sections it is given", () => {
    mountLayout();
    const aside = document.body.querySelector<HTMLElement>("aside");
    const sections = Array.from(
      aside?.querySelectorAll<HTMLElement>("nav section") ?? [],
    );

    expect(
      sections.map((section) => section.getAttribute("aria-label")),
    ).toEqual(["Workspace", "Instance"]);
    expect(sections[0]?.textContent).toContain("Audit log");
  });

  it("marks the item a click is loading and keeps the open page current", async () => {
    controller.pendingPage.value = "status";
    mountLayout();
    const aside = document.body.querySelector<HTMLElement>("aside");
    const pending = aside?.querySelector<HTMLElement>("[data-pending]");

    expect(pending?.textContent).toContain("Status");
    expect(pending?.className).toContain("bg-accent-soft");
    // Screen readers still hear the page that is open.
    expect(
      aside?.querySelector('[aria-current="page"]')?.textContent,
    ).toContain("Projects");
  });

  it("starts loading a page when the pointer or focus reaches its link", () => {
    mountLayout();
    const link = Array.from(
      document.body.querySelectorAll<HTMLElement>("aside nav a"),
    ).find((element) => element.textContent?.includes("Audit log"));

    link?.dispatchEvent(new Event("pointerenter"));
    link?.dispatchEvent(new FocusEvent("focus"));
    link?.dispatchEvent(new Event("touchstart"));

    expect(controller.prefetch.mock.calls).toEqual([
      ["audit"],
      ["audit"],
      ["audit"],
    ]);
  });

  it("signs out through the controller from the account menu", async () => {
    mountLayout();
    const aside = document.body.querySelector<HTMLElement>("aside");
    aside
      ?.querySelector<HTMLButtonElement>('[data-testid="account-menu-button"]')
      ?.click();
    await nextTick();

    aside
      ?.querySelector<HTMLButtonElement>('[data-testid="logout-button"]')
      ?.click();
    expect(controller.logout).toHaveBeenCalledTimes(1);
  });

  it("leaves Personal tokens out when the controller hides it", async () => {
    controller.showPersonalTokens.value = false;
    mountLayout();
    const aside = document.body.querySelector<HTMLElement>("aside");

    aside
      ?.querySelector<HTMLButtonElement>('[data-testid="account-menu-button"]')
      ?.click();
    await nextTick();

    expect(
      aside?.querySelector('[data-testid="account-menu"]')?.textContent,
    ).not.toContain("Personal tokens");
  });

  it("hands the Cloud console address to the account menu", async () => {
    controller.cloudConsoleUrl.value = "https://cloud.dopbase.com";
    mountLayout();
    const aside = document.body.querySelector<HTMLElement>("aside");

    aside
      ?.querySelector<HTMLButtonElement>('[data-testid="account-menu-button"]')
      ?.click();
    await nextTick();

    expect(
      aside
        ?.querySelector('[data-testid="cloud-console-link"]')
        ?.getAttribute("href"),
    ).toBe("https://cloud.dopbase.com");
  });
});
