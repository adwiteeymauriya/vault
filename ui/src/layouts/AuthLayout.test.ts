import { createApp, h } from "vue";
import { afterEach, describe, expect, it } from "vitest";
import AuthLayout from "./AuthLayout.vue";

let app: ReturnType<typeof createApp> | null = null;
const start = window.location.href;

type Happy = { happyDOM?: { setURL(url: string): void } };

/** Serves the page from `url`, as the server would. */
function at(url: string): void {
  (window as unknown as Happy).happyDOM?.setURL(url);
}

function mount(
  props: { version?: string } = {},
  slots: Record<string, () => unknown> = {},
): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({ render: () => h(AuthLayout, props, slots) });
  app.mount(host);
  return host;
}

const byId = (host: HTMLElement, id: string) =>
  host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
  at(start);
});

describe("AuthLayout", () => {
  it("names a self-hosted server and this build's version", () => {
    at("http://vault.acme.com/login");
    const host = mount();

    const footer = byId(host, "auth-version")?.textContent?.replace(
      /\s+/g,
      " ",
    );
    expect(footer?.trim()).toBe(`Self-hosted, Vault ${__APP_VERSION__}`);
  });

  it("says Secure cloud on a dopbase.dev workspace", () => {
    at("https://acme.dopbase.dev/login");
    const host = mount();
    expect(byId(host, "auth-version")?.textContent).toContain("Secure cloud,");
  });

  it("prefers the server's own version once it answers", () => {
    const host = mount({ version: "9.9.9" });
    expect(byId(host, "auth-version")?.textContent).toContain("Vault 9.9.9");
  });

  it("shows the dial at full strength behind the headline", () => {
    const host = mount();
    expect(byId(host, "auth-artwork-layer")?.className).not.toContain(
      "opacity-40",
    );
  });

  it("puts a page's own note before the version", () => {
    const host = mount(
      {},
      { footer: () => h("span", { "data-testid": "note" }, "Need help?") },
    );
    const footer = byId(host, "auth-footer")!;

    expect(footer.firstElementChild?.getAttribute("data-testid")).toBe("note");
    expect(footer.lastElementChild?.getAttribute("data-testid")).toBe(
      "auth-version",
    );
  });

  it("lets a page replace the headline with its own aside", () => {
    const host = mount(
      {},
      { aside: () => h("div", { "data-testid": "own-aside" }, "Steps") },
    );

    expect(byId(host, "own-aside")).not.toBeNull();
    expect(byId(host, "auth-headline")).toBeNull();
  });

  it("dims the dial behind a page's own aside", () => {
    const host = mount(
      {},
      { aside: () => h("div", { "data-testid": "own-aside" }, "Steps") },
    );

    expect(byId(host, "auth-artwork")).not.toBeNull();
    expect(byId(host, "auth-artwork-layer")?.className).toContain("opacity-40");
  });
});
