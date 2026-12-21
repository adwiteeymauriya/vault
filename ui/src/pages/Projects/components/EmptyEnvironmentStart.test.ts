/* eslint-disable vue/one-component-per-file */
import { createApp, nextTick, type App } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import EmptyEnvironmentStart from "./EmptyEnvironmentStart.vue";
import type { CopySource } from "./EmptyEnvironment.controller";
import { installQueryLayer } from "~/tests/pinia";
import { signInAs } from "~/tests/people";
import { useAuthStore } from "~/stores/auth.store";

const readable: CopySource = {
  id: "env_staging",
  name: "staging",
  secretCount: 12,
  canCopyValues: true,
};
const keysOnly: CopySource = {
  id: "env_prod",
  name: "prod",
  secretCount: 1,
  canCopyValues: false,
};

let app: App | null = null;
const handlers = {
  onReview: vi.fn(),
  onChooseFile: vi.fn(),
  onDropFile: vi.fn(),
  onPasteEnv: vi.fn(),
  onAddOne: vi.fn(),
};

function mount(sources: CopySource[], importing = false) {
  signInAs([], { adminId: "usr_root", role: "root" });
  const auth = useAuthStore();
  auth.session = { ...auth.session!, features: ["secret_editor"] };
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(EmptyEnvironmentStart, {
    projectName: "payments",
    environmentName: "dev",
    sources,
    importing,
    ...handlers,
  });
  installQueryLayer(app);
  app.mount(host);
  return { host };
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
  return Array.from(host.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.includes(text),
  )!;
}

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("EmptyEnvironmentStart", () => {
  function review(host: HTMLElement): void {
    host
      .querySelector<HTMLButtonElement>('[data-testid="review-keys"]')!
      .click();
  }

  it("copies keys only by default", () => {
    const { host } = mount([readable, keysOnly]);

    review(host);

    expect(handlers.onReview).toHaveBeenCalledWith(readable, false);
  });

  it("copies values too once asked", async () => {
    const { host } = mount([readable, keysOnly]);

    button(host, "Keys and values").click();
    await nextTick();
    review(host);

    expect(handlers.onReview).toHaveBeenCalledWith(readable, true);
  });

  it("counts each source's secrets in its option", () => {
    const { host } = mount([readable, keysOnly]);

    const labels = Array.from(host.querySelectorAll("option")).map((option) =>
      option.textContent?.trim(),
    );
    expect(labels).toEqual(["staging · 12 secrets", "prod · 1 secret"]);
  });

  it("shows the import command for this environment", () => {
    const { host } = mount([readable]);

    expect(host.textContent).toContain("vault import payments/dev .env");
  });

  it("says values start empty when the source's values are out of reach", async () => {
    const { host } = mount([readable, keysOnly]);
    const select = host.querySelector("select")!;
    select.value = "env_prod";
    select.dispatchEvent(new Event("change"));
    await nextTick();

    expect(host.textContent).toContain("but not its values");
    expect(button(host, "Review 1 key")).toBeDefined();
    expect(host.querySelector("select")?.textContent).toContain(
      "prod · 1 secret",
    );
  });

  it.each([
    ["Choose a file", handlers.onChooseFile],
    ["Paste .env", handlers.onPasteEnv],
    ["Add secret", handlers.onAddOne],
  ])("reports the drop zone's %s button", (label, handler) => {
    const { host } = mount([readable]);

    button(host, label).click();

    expect(handler).toHaveBeenCalledOnce();
  });

  it("reports a file dropped on the drop zone", async () => {
    const { host } = mount([readable]);
    const file = new File(["A=1"], ".env");
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });

    host.querySelector('[data-testid="env-drop-zone"]')!.dispatchEvent(drop);
    await nextTick();

    expect(handlers.onDropFile).toHaveBeenCalledWith(file);
  });

  it("falls back to the first source when the picked one goes away", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const { ref, h } = await import("vue");
    const sources = ref<CopySource[]>([keysOnly, readable]);
    signInAs([]);
    app = createApp({
      render: () =>
        h(EmptyEnvironmentStart, {
          projectName: "payments",
          environmentName: "dev",
          sources: sources.value,
          importing: false,
        }),
    });
    installQueryLayer(app);
    app.mount(host);

    sources.value = [readable];
    await nextTick();
    await nextTick();

    expect(host.querySelector("select")?.value).toBe("env_staging");
  });

  it("keeps the file buttons disabled while a file is read", () => {
    const { host } = mount([readable], true);

    expect(button(host, "Choose a file").disabled).toBe(true);
  });
});
