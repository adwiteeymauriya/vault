/* eslint-disable vue/one-component-per-file */
import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import AccountMenu from "./AccountMenu.vue";

let app: ReturnType<typeof createApp> | null = null;

async function mount(
  props: {
    showPersonalTokens?: boolean;
    cloudConsoleUrl?: string | null;
    loggingOut?: boolean;
  } = {},
  onLogout = vi.fn(),
): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({
    render: () =>
      h(AccountMenu, {
        email: "root@dopbase.com",
        roleName: "Root",
        showPersonalTokens: props.showPersonalTokens ?? true,
        cloudConsoleUrl: props.cloudConsoleUrl ?? null,
        loggingOut: props.loggingOut ?? false,
        onLogout,
      }),
  });
  app.component(
    "RouterLink",
    defineComponent({
      emits: ["click"],
      setup(_, { slots, emit }) {
        return () =>
          h(
            "a",
            { href: "#", onClick: () => emit("click") },
            slots.default?.(),
          );
      },
    }),
  );
  app.mount(host);
  await nextTick();
  return host;
}

const byId = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function openMenu(host: HTMLElement): Promise<void> {
  byId(host, "account-menu-button")?.click();
  await nextTick();
}

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

const hasLink = (host: HTMLElement, name: string) =>
  Array.from(host.querySelectorAll("a")).some((link) =>
    link.textContent?.includes(name),
  );

describe("AccountMenu", () => {
  it("opens from its button", async () => {
    const host = await mount();
    expect(byId(host, "account-menu")).toBeNull();

    await openMenu(host);

    expect(byId(host, "account-menu")).not.toBeNull();
    expect(
      byId(host, "account-menu-button")?.getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("links to Personal tokens when it's told to", async () => {
    const host = await mount({ showPersonalTokens: true });
    await openMenu(host);
    expect(hasLink(host, "Personal tokens")).toBe(true);
  });

  it("leaves Personal tokens out when it's told to", async () => {
    const host = await mount({ showPersonalTokens: false });
    await openMenu(host);
    expect(hasLink(host, "Personal tokens")).toBe(false);
  });

  it("opens the Cloud console in a new tab when given its address", async () => {
    const host = await mount({
      cloudConsoleUrl: "https://cloud.dopbase.com",
    });
    await openMenu(host);
    const link = byId(host, "cloud-console-link") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://cloud.dopbase.com");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
  });

  it("leaves the Cloud console link out without an address", async () => {
    const host = await mount({ cloudConsoleUrl: null });
    await openMenu(host);
    expect(byId(host, "cloud-console-link")).toBeNull();
  });

  it("asks to sign out once per click", async () => {
    const onLogout = vi.fn();
    const host = await mount({}, onLogout);
    await openMenu(host);
    byId(host, "logout-button")?.click();
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it("closes on a chosen link", async () => {
    const host = await mount();
    await openMenu(host);
    host.querySelector<HTMLAnchorElement>("a")?.click();
    await nextTick();
    expect(byId(host, "account-menu")).toBeNull();
  });

  it("closes on an outside click but not on a click inside", async () => {
    const host = await mount();
    await openMenu(host);
    byId(host, "account-menu")?.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true }),
    );
    await nextTick();
    expect(byId(host, "account-menu")).not.toBeNull();
    document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await nextTick();
    expect(byId(host, "account-menu")).toBeNull();
  });

  it("closes on Escape, not on other keys", async () => {
    const host = await mount();
    await openMenu(host);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await nextTick();
    expect(byId(host, "account-menu")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(byId(host, "account-menu")).toBeNull();
  });

  it("says it's signing out and won't take another click meanwhile", async () => {
    const host = await mount({ loggingOut: true });
    await openMenu(host);
    const logout = byId(host, "logout-button") as HTMLButtonElement;
    expect(logout.textContent).toContain("Signing out…");
    expect(logout.disabled).toBe(true);
  });
});
