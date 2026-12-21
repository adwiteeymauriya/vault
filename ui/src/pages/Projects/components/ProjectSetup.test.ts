/* eslint-disable vue/one-component-per-file */
import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as environmentsApi from "~/services/environments.api";
import type { Environment } from "~/services";
import { installQueryLayer } from "~/tests/pinia";
import { settle } from "~/tests/people";
import ProjectSetup from "./ProjectSetup.vue";

vi.mock("~/services/environments.api");

function environment(name: string): Environment {
  return {
    id: `env_${name}`,
    projectId: "prj_pay",
    projectName: "payments",
    name,
    createdAt: "",
    updatedAt: "",
  };
}

let app: ReturnType<typeof createApp> | null = null;
const onCreated = vi.fn();

function mount(links: { accessTo?: string; settingsTo?: string } = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({
    render: () =>
      h(ProjectSetup, { projectName: "payments", onCreated, ...links }),
  });
  app.component(
    "RouterLink",
    defineComponent({
      props: { to: { type: [Object, String], required: true } },
      setup(props, { slots, attrs }) {
        return () =>
          h(
            "a",
            { ...attrs, href: "#", "data-to": JSON.stringify(props.to) },
            slots.default?.(),
          );
      },
    }),
  );
  installQueryLayer(app);
  app.mount(host);
  return host;
}

function find(host: HTMLElement, id: string): HTMLElement | null {
  return host.querySelector(`[data-testid="${id}"]`);
}

function button(host: HTMLElement, text: string) {
  return Array.from(host.querySelectorAll("button")).find((candidate) =>
    candidate.textContent?.trim().startsWith(text),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(environmentsApi.createEnvironment).mockImplementation(
    async (_project, name) => environment(name),
  );
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
});

describe("ProjectSetup", () => {
  it("points the CLI commands at the first ticked environment", async () => {
    const host = mount();
    const checkbox = rowInput(
      host,
      "local",
      'input[type="checkbox"]:not([role])',
    );
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));
    await nextTick();

    expect(host.textContent).toContain("vault env create payments/stag");
    expect(host.textContent).toContain("vault run payments/stag --");
  });

  it("links each side card to the route it was given", () => {
    const host = mount({ accessTo: "/access", settingsTo: "/settings" });

    expect(find(host, "setup-access")?.dataset.to).toBe('"/access"');
    expect(find(host, "setup-settings")?.dataset.to).toBe('"/settings"');
  });

  function addName(host: HTMLElement, name: string): void {
    const input = find(host, "setup-add")!.querySelector("input")!;
    input.value = name;
    input.dispatchEvent(new Event("input"));
    find(host, "setup-add")!.dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
  }

  function rowInput(
    host: HTMLElement,
    name: string,
    selector: string,
  ): HTMLInputElement {
    return find(host, `setup-row-${name}`)!.querySelector<HTMLInputElement>(
      selector,
    )!;
  }

  it.each([
    [{ accessTo: "/access" }, "setup-access", "setup-settings"],
    [{ settingsTo: "/settings" }, "setup-settings", "setup-access"],
  ])("shows only the link it was given: %o", (links, shown, hidden) => {
    const host = mount(links);

    expect(find(host, shown)).not.toBeNull();
    expect(find(host, hidden)).toBeNull();
  });

  it("adds a typed name to the list", async () => {
    const host = mount();

    addName(host, "qa");
    await nextTick();

    expect(find(host, "setup-row-qa")).not.toBeNull();
  });

  it("leaves an unticked row out of Create", async () => {
    const host = mount();
    const checkbox = rowInput(
      host,
      "stag",
      'input[type="checkbox"]:not([role])',
    );
    checkbox.checked = false;
    checkbox.dispatchEvent(new Event("change"));
    await nextTick();

    find(host, "setup-create")!.click();
    await settle();

    expect(
      vi
        .mocked(environmentsApi.createEnvironment)
        .mock.calls.map(([, name]) => name),
    ).toEqual(["local", "prod"]);
  });

  it("creates a row protected once its switch is on", async () => {
    const host = mount();
    const toggle = rowInput(host, "stag", 'input[role="switch"]');
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await nextTick();

    find(host, "setup-create")!.click();
    await settle();

    expect(environmentsApi.createEnvironment).toHaveBeenCalledWith(
      "payments",
      "stag",
      true,
    );
  });

  it("takes an added row off the list", async () => {
    const host = mount();
    addName(host, "qa");
    await nextTick();

    host
      .querySelector<HTMLButtonElement>('[aria-label="Take qa off the list"]')!
      .click();
    await nextTick();

    expect(find(host, "setup-row-qa")).toBeNull();
  });

  it("creates the environments and opens the first", async () => {
    const host = mount();

    find(host, "setup-create")!.click();
    await settle();

    expect(environmentsApi.createEnvironment).toHaveBeenCalledTimes(3);
    expect(onCreated).toHaveBeenCalledWith("local");
    expect(find(host, "setup-row-local")?.textContent).toContain("Created");
  });

  it("stops at a failure and offers to open what was made", async () => {
    vi.mocked(environmentsApi.createEnvironment).mockImplementation(
      async (_project, name) => {
        if (name === "stag") throw new Error("Too many environments.");
        return environment(name);
      },
    );
    const host = mount();

    find(host, "setup-create")!.click();
    await settle();
    await nextTick();

    expect(find(host, "setup-row-stag")?.textContent).toContain(
      "Too many environments.",
    );
    button(host, "Open local")!.click();
    await settle();
    expect(onCreated).toHaveBeenCalledWith("local");
  });

  it("shows a row as it is being created", async () => {
    vi.mocked(environmentsApi.createEnvironment).mockReturnValue(
      new Promise(() => undefined),
    );
    const host = mount();

    find(host, "setup-create")!.click();
    await nextTick();

    expect(find(host, "setup-row-local")?.textContent).toContain("Creating…");
  });
});
