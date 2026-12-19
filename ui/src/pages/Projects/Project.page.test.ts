/* eslint-disable vue/one-component-per-file */
import { createApp, defineComponent, h, nextTick, type App } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Environment, Project } from "~/services";
import * as projectsApi from "~/services/projects.api";
import * as environmentsApi from "~/services/environments.api";
import { installQueryLayer } from "~/tests/pinia";

const { controller, stub, reset } = await vi.hoisted(async () => {
  const { defineComponent: define, h: render, ref } = await import("vue");

  /**
   * A child that renders its name, the props named in `shown` as
   * `data-<prop>` attributes, and a button per event it reports.
   */
  function stub(name: string, events: string[] = [], shown: string[] = []) {
    return define({
      name,
      inheritAttrs: false,
      emits: events,
      setup(_, { emit, expose, attrs }) {
        const opened = ref(0);
        expose({ openEnvironmentMenu: () => opened.value++ });
        return () =>
          render(
            "div",
            {
              "data-stub": name,
              "data-opened": opened.value,
              ...Object.fromEntries(
                shown.map((prop) => [`data-${prop}`, String(attrs[prop])]),
              ),
            },
            [
              name,
              ...events.map((event) =>
                render(
                  "button",
                  {
                    type: "button",
                    "data-event": `${name}:${event}`,
                    onClick: () => emit(event, `${name}-${event}`),
                  },
                  event,
                ),
              ),
            ],
          );
      },
    });
  }

  function state() {
    return {
      projects: null as Project[] | null,
      environments: null as Environment[] | null,
      loadError: null as string | null,
      projectsError: null as string | null,
      projectName: "payments",
      project: null as Project | null,
      environment: null as Environment | null,
      environmentName: null as string | null,
      environmentMissing: false,
      activeTab: "secrets",
      projectLevel: false,
      tabs: [] as { key: string; label: string; to: object }[],
      meter: null,
      managesEnvironment: false,
      managesProject: false,
    };
  }

  const refs = Object.fromEntries(
    Object.entries(state()).map(([key, value]) => [key, ref(value)]),
  );
  const controller = {
    ...refs,
    switchProject: vi.fn(),
    switchEnvironment: vi.fn(),
    reload: vi.fn(),
    reloadProjects: vi.fn(),
    refresh: vi.fn(),
    openActivity: vi.fn(),
    openEnvironment: vi.fn(),
    createEnvironment: vi.fn(async () => undefined),
  };
  function reset(): void {
    for (const [key, value] of Object.entries(state()))
      refs[key]!.value = value;
  }
  return { controller, stub, reset };
});

const { real } = vi.hoisted(() => ({ real: { on: false } }));
vi.mock("./Project.controller", async (original) => {
  const actual = await original<typeof import("./Project.controller")>();
  return {
    useProjectController: () =>
      real.on ? actual.useProjectController() : controller,
  };
});
const route = vi.hoisted(() => ({
  name: "environment",
  params: { projectRef: "payments", environmentName: "prod" },
}));
vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("~/services/http.client", async (original) => ({
  ...(await original<typeof import("~/services/http.client")>()),
  apiRequest: vi.fn(async (path: string) => ({
    message: "ok",
    data: [
      {
        id: path.split("/").at(-2),
        path: "/",
        level: "manage",
      },
    ],
  })),
}));
vi.mock("~/services/projects.api");
vi.mock("~/services/environments.api");
vi.mock("./components/ContextBar.vue", () => ({
  default: stub(
    "ContextBar",
    [
      "run",
      "new-environment",
      "switch-project",
      "switch-environment",
      "retry-projects",
    ],
    ["projects-failed"],
  ),
}));
vi.mock("./components/SecretsPanel.vue", () => ({
  default: stub("SecretsPanel"),
}));
vi.mock("./components/ComparePanel.vue", () => ({
  default: stub("ComparePanel", ["new-environment"]),
}));
vi.mock("./components/TokensPanel.vue", () => ({
  default: stub("TokensPanel", ["activity"]),
}));
vi.mock("./components/AccessPanel.vue", () => ({
  default: stub("AccessPanel"),
}));
vi.mock("./components/ActivityPanel.vue", () => ({
  default: stub("ActivityPanel", [], ["project-id"]),
}));
vi.mock("./components/SettingsPanel.vue", () => ({
  default: stub("SettingsPanel", ["changed"]),
}));
vi.mock("./components/RunDialog.vue", () => ({
  default: stub("RunDialog", ["close"], ["open"]),
}));
vi.mock("./components/NameDialog.vue", () => ({
  default: stub("NameDialog", ["close"], ["open"]),
}));
vi.mock("./components/ProjectSetup.vue", () => ({
  default: stub("ProjectSetup", ["created"]),
}));
vi.mock("~/layouts", async () => {
  const { defineComponent: define, h: render } = await import("vue");
  return {
    DashboardLayout: define({
      setup(_, { slots }) {
        return () => render("div", slots.default?.());
      },
    }),
  };
});

import ProjectPage from "./Project.page.vue";

const payments: Project = {
  id: "prj_1",
  name: "payments",
  level: "project_manager",
  createdAt: "",
  updatedAt: "",
};
const prod: Environment = {
  id: "env_2",
  projectId: "prj_1",
  projectName: "payments",
  name: "prod",
  level: "manage",
  protected: true,
  createdAt: "",
  updatedAt: "",
};

type Refs = Record<string, { value: unknown }>;
function set(values: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(values))
    (controller as unknown as Refs)[key]!.value = value;
}

const tab = (key: string) => ({ key, label: key, to: { name: key } });

let app: App | null = null;

function mountPage(): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({ render: () => h(ProjectPage) });
  installQueryLayer(app);
  app.component(
    "RouterLink",
    defineComponent({
      props: { to: { type: Object, required: true } },
      setup(_, { slots, attrs }) {
        return () => h("a", { ...attrs, href: "#" }, slots.default?.());
      },
    }),
  );
  app.mount(host);
  return host;
}

function stubbed(host: HTMLElement, name: string): HTMLElement | null {
  return host.querySelector(`[data-stub="${name}"]`);
}

async function fire(host: HTMLElement, event: string): Promise<void> {
  host.querySelector<HTMLButtonElement>(`[data-event="${event}"]`)!.click();
  await nextTick();
}

function button(host: HTMLElement, text: string): HTMLButtonElement {
  return Array.from(host.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text,
  )!;
}

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
  reset();
  real.on = false;
  vi.clearAllMocks();
});

describe("Project page", () => {
  it("shows a skeleton while the environments load", () => {
    const host = mountPage();

    expect(
      host.querySelector('[data-testid="project-skeleton"]'),
    ).not.toBeNull();
    expect(host.querySelector('nav[aria-label="Project sections"]')).toBeNull();
  });

  it("offers Try again when the environments fail to load", () => {
    set({ loadError: "Could not load this project's environments." });
    const host = mountPage();

    button(host, "Try again").click();
    expect(controller.reload).toHaveBeenCalledOnce();
  });

  it("offers Try again when a project tab can't read the project", () => {
    set({
      environments: [prod],
      projectLevel: true,
      activeTab: "access",
      projectsError: "Could not load this project's details.",
    });
    const host = mountPage();

    button(host, "Try again").click();
    expect(controller.reloadProjects).toHaveBeenCalledOnce();
  });

  it("tells the context bar when the project list failed", () => {
    set({ projectsError: "Could not load this project's details." });
    const host = mountPage();

    expect(stubbed(host, "ContextBar")?.dataset.projectsFailed).toBe("true");
  });

  it("reloads the project list when the context bar asks", async () => {
    const host = mountPage();

    await fire(host, "ContextBar:retry-projects");

    expect(controller.reloadProjects).toHaveBeenCalledOnce();
  });

  it("walks a project manager through setting up an empty project", async () => {
    set({
      environments: [],
      projects: [payments],
      project: payments,
      managesProject: true,
      tabs: [tab("access"), tab("settings")],
    });
    const host = mountPage();

    expect(stubbed(host, "ProjectSetup")).not.toBeNull();
    await fire(host, "ProjectSetup:created");
    expect(controller.openEnvironment).toHaveBeenCalledWith(
      "ProjectSetup-created",
    );
  });

  it("waits for the project list before choosing the empty state", () => {
    set({ environments: [] });
    const host = mountPage();

    expect(
      host.querySelector('[data-testid="project-skeleton"]'),
    ).not.toBeNull();
  });

  it("lets a manager create the first environment from the empty state", async () => {
    set({ environments: [], projects: [], managesProject: true });
    const host = mountPage();

    button(host, "New environment").click();
    await nextTick();

    expect(stubbed(host, "NameDialog")?.dataset.open).toBe("true");
  });

  it("closes New environment when the dialog asks", async () => {
    set({ environments: [], projects: [], managesProject: true });
    const host = mountPage();
    button(host, "New environment").click();
    await nextTick();

    await fire(host, "NameDialog:close");

    expect(stubbed(host, "NameDialog")?.dataset.open).toBe("false");
  });

  it("tells everyone else nobody has made one yet", () => {
    set({ environments: [], projects: [] });
    const host = mountPage();

    expect(host.textContent).toContain("Nobody has created an environment");
  });

  it("says when the named environment is missing", () => {
    set({
      environments: [prod],
      environmentMissing: true,
      environmentName: "gone",
    });
    const host = mountPage();

    expect(
      host.querySelector('[data-testid="environment-missing"]')?.textContent,
    ).toContain("No environment called gone");
  });

  describe("on a protected environment's Secrets", () => {
    beforeEach(() => {
      set({
        environments: [prod],
        projects: [payments],
        project: payments,
        environment: prod,
        managesProject: true,
        tabs: [tab("secrets"), tab("access")],
      });
    });

    it("draws the amber rail", () => {
      const host = mountPage();

      expect(host.querySelector("[data-protected]")).not.toBeNull();
    });

    it("shows Secrets as the current tab", () => {
      const host = mountPage();

      expect(stubbed(host, "SecretsPanel")).not.toBeNull();
      expect(
        host.querySelector('[aria-current="page"]')?.textContent,
      ).toContain("secrets");
    });

    it("opens Run from the context bar and closes it", async () => {
      const host = mountPage();

      await fire(host, "ContextBar:run");
      expect(stubbed(host, "RunDialog")?.dataset.open).toBe("true");
      await fire(host, "RunDialog:close");
      expect(stubbed(host, "RunDialog")?.dataset.open).toBe("false");
    });

    it("opens New environment from the context bar", async () => {
      const host = mountPage();

      await fire(host, "ContextBar:new-environment");

      expect(stubbed(host, "NameDialog")?.dataset.open).toBe("true");
    });

    it.each([
      ["switch-project", controller.switchProject],
      ["switch-environment", controller.switchEnvironment],
    ])(
      "hands the context bar's %s to the controller",
      async (event, handler) => {
        const host = mountPage();

        await fire(host, `ContextBar:${event}`);

        expect(handler).toHaveBeenCalledWith(`ContextBar-${event}`);
      },
    );

    it("opens the environment switcher on E", async () => {
      const host = mountPage();

      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "e", bubbles: true }),
      );
      await nextTick();

      expect(stubbed(host, "ContextBar")?.dataset.opened).toBe("1");
    });
  });

  it("draws no rail on an environment that isn't protected", () => {
    set({
      environments: [prod],
      environment: { ...prod, protected: false },
      activeTab: "compare",
      tabs: [tab("compare")],
    });
    const host = mountPage();

    expect(host.querySelector("[data-protected]")).toBeNull();
  });

  it("opens New environment from Compare", async () => {
    set({
      environments: [prod],
      environment: { ...prod, protected: false },
      activeTab: "compare",
      tabs: [tab("compare")],
    });
    const host = mountPage();

    await fire(host, "ComparePanel:new-environment");

    expect(stubbed(host, "NameDialog")?.dataset.open).toBe("true");
  });

  it("shows Tokens and opens activity from it", async () => {
    set({
      environments: [prod],
      environment: prod,
      activeTab: "tokens",
      managesEnvironment: true,
      tabs: [tab("tokens")],
    });
    const host = mountPage();

    await fire(host, "TokensPanel:activity");
    expect(controller.openActivity).toHaveBeenCalled();
  });

  it("shows Access once the project's level is known", () => {
    set({
      environments: [prod],
      project: payments,
      activeTab: "access",
      projectLevel: true,
      tabs: [tab("access")],
    });
    const host = mountPage();

    expect(stubbed(host, "AccessPanel")).not.toBeNull();
  });

  it("shows Activity for the environment's project while the project is unknown", () => {
    set({
      environments: [prod],
      environment: prod,
      project: null,
      activeTab: "activity",
      tabs: [tab("activity")],
    });
    const host = mountPage();

    expect(stubbed(host, "ActivityPanel")?.dataset.projectId).toBe("prj_1");
  });

  it("shows Settings and refreshes after a change", async () => {
    set({
      environments: [prod],
      project: payments,
      activeTab: "settings",
      projectLevel: true,
      tabs: [tab("settings")],
    });
    const host = mountPage();

    await fire(host, "SettingsPanel:changed");
    expect(controller.refresh).toHaveBeenCalled();
  });

  it("shows the empty state instead of a project tab you can't open", () => {
    set({
      environments: [],
      project: payments,
      projects: [payments],
      activeTab: "settings",
      projectLevel: true,
      tabs: [tab("access")],
    });
    const host = mountPage();

    expect(host.querySelector("h3")).not.toBeNull();
    expect(stubbed(host, "SettingsPanel")).toBeNull();
  });
});

describe("Project page with its controller", () => {
  beforeEach(() => {
    real.on = true;
    vi.mocked(environmentsApi.listEnvironments).mockResolvedValue([prod]);
  });

  it("opens the environment named in the address on its Secrets tab", async () => {
    vi.mocked(projectsApi.listProjects).mockResolvedValue([payments]);
    const host = mountPage();

    await vi.waitFor(() =>
      expect(stubbed(host, "SecretsPanel")).not.toBeNull(),
    );
    expect(host.querySelector("[data-protected]")).not.toBeNull();
    const nav = host.querySelector('nav[aria-label="Project sections"]')!;
    expect(nav.querySelectorAll("a")).toHaveLength(6);
    expect(nav.querySelector('[aria-current="page"]')?.textContent).toContain(
      "Secrets",
    );
  });

  it("says in the context bar that the project list failed, until Try again loads it", async () => {
    vi.mocked(projectsApi.listProjects)
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue([payments]);
    const host = mountPage();
    await vi.waitFor(() =>
      expect(stubbed(host, "ContextBar")?.dataset.projectsFailed).toBe("true"),
    );

    await fire(host, "ContextBar:retry-projects");

    await vi.waitFor(() =>
      expect(stubbed(host, "ContextBar")?.dataset.projectsFailed).toBe("false"),
    );
    expect(projectsApi.listProjects).toHaveBeenCalledTimes(2);
  });
});
