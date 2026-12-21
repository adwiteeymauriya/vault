/* eslint-disable vue/one-component-per-file */
import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as projectsApi from "~/services/projects.api";
import * as environmentsApi from "~/services/environments.api";
import { installQueryLayer } from "~/tests/pinia";

const { controller, payments, prod } = await vi.hoisted(async () => {
  const { ref } = await import("vue");
  const payments = {
    id: "prj_1",
    name: "payments",
    createdAt: "",
    updatedAt: "",
  };
  const prod = {
    id: "env_1",
    projectId: "prj_1",
    projectName: "payments",
    name: "prod",
    protected: true,
    createdAt: "",
    updatedAt: "",
  };
  return {
    payments,
    prod,
    controller: {
      projects: ref<unknown[] | null>([payments]),
      loadError: ref<string | null>(null),
      load: vi.fn(),
      filter: ref(""),
      rows: ref<unknown[]>([
        {
          project: payments,
          environmentCount: 8,
          expanded: true,
          environments: [
            {
              environment: prod,
              meter: { label: "Names only", filled: 1, strong: false },
              updated: "4m ago",
              canManage: true,
            },
          ],
          hiddenCount: 2,
          canManage: true,
        },
      ]),
      toggleProject: vi.fn(),
      showAllEnvironments: vi.fn(),
      openEnvironment: vi.fn(),
      openProjectAccess: vi.fn(),
      canCreateProjects: ref(true),
      showSetupChecklist: ref(false),
      accountEmail: ref("root@dopbase.com"),
      signInMethods: ref<unknown>(null),
      nameDialog: ref<unknown>(null),
      nameDialogCopy: ref({
        title: "New project",
        label: "Project name",
        initialName: "",
        submitLabel: "Create",
        hint: "",
        placeholder: "",
      }),
      submitName: vi.fn(async () => undefined),
      deleting: ref(null),
      deleteCounts: ref([]),
      deleteLoading: ref(false),
      deleteError: ref(null),
      startDelete: vi.fn(),
      cancelDelete: vi.fn(),
      confirmDelete: vi.fn(),
    },
  };
});

const { real } = vi.hoisted(() => ({ real: { on: false } }));
vi.mock("./Projects.controller", async (original) => {
  const actual = await original<typeof import("./Projects.controller")>();
  return {
    useProjectsController: () =>
      real.on ? actual.useProjectsController() : controller,
  };
});
vi.mock("vue-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("~/services/projects.api");
vi.mock("~/services/environments.api");
vi.mock("~/services/auth.api");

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

import ProjectsPage from "./Projects.page.vue";

let app: ReturnType<typeof createApp> | null = null;
const initialRows = controller.rows.value;
const initialProjects = controller.projects.value;

function mountPage(): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({ render: () => h(ProjectsPage) });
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

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text,
  );
}

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
  controller.projects.value = initialProjects;
  controller.rows.value = initialRows;
  controller.canCreateProjects.value = true;
  controller.showSetupChecklist.value = false;
  controller.signInMethods.value = null;
  controller.filter.value = "";
  controller.nameDialog.value = null;
  controller.loadError.value = null;
  (controller.deleting as unknown as { value: unknown }).value = null;
  real.on = false;
  vi.clearAllMocks();
});

describe("Projects page", () => {
  it("counts each project's environments", () => {
    const host = mountPage();

    expect(
      host.querySelector('button[aria-expanded="true"]')?.textContent,
    ).toContain("8 environments");
  });

  it("marks a protected environment", () => {
    const host = mountPage();

    expect(
      host.querySelector('a[aria-label="Open secrets in payments / prod"]')
        ?.textContent,
    ).toContain("protected");
  });

  it("offers every environment of a project that shows only some", () => {
    mountPage();

    expect(button("Show all 8 environments")).toBeDefined();
  });

  it("shows each environment's ID", () => {
    const host = mountPage();

    expect(
      host.querySelector(
        '[data-testid="project-tree"] [data-testid="environment-id"]',
      )?.textContent,
    ).toContain("env_1");
  });

  it("copies an environment's ID without opening it", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const host = mountPage();

    host
      .querySelector<HTMLButtonElement>('[data-testid="environment-id"]')!
      .click();

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("env_1"));
    expect(controller.openEnvironment).not.toHaveBeenCalled();
  });

  it("opens an environment from its row", () => {
    const host = mountPage();

    host
      .querySelector<HTMLAnchorElement>(
        'a[aria-label="Open secrets in payments / prod"]',
      )!
      .click();

    expect(controller.openEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({ id: "env_1" }),
    );
  });

  it("opens and closes a project from its row", () => {
    mountPage();

    // The project row's toggle is the button that reports aria-expanded.
    Array.from(document.querySelectorAll("button[aria-expanded]"))
      .find((candidate) => candidate.textContent?.includes("payments"))
      ?.dispatchEvent(new MouseEvent("click"));

    expect(controller.toggleProject).toHaveBeenCalledWith("prj_1");
  });

  it("shows all of a project's environments from Show all", () => {
    mountPage();

    button("Show all 8 environments")?.click();

    expect(controller.showAllEnvironments).toHaveBeenCalledWith("prj_1");
  });

  it("starts a new project from the header", async () => {
    mountPage();

    button("New project")?.click();
    await nextTick();

    expect(controller.nameDialog.value).toEqual({ kind: "new-project" });
  });

  it("says when the filter matches nothing", () => {
    controller.rows.value = [];
    controller.filter.value = "billing";
    const host = mountPage();

    expect(
      host.querySelector('[data-testid="projects-no-match"]')?.textContent,
    ).toContain("Nothing matches “billing”.");
  });

  it("invites creators to make the first project, with the CLI command", () => {
    controller.projects.value = [];
    controller.rows.value = [];
    const host = mountPage();

    expect(host.textContent).toContain("Create your first project");
    expect(host.textContent).toContain("vault project create payments");
    expect(button("New project")).toBeDefined();
  });

  it("carries on the setup steps for root, signed in with their account", () => {
    controller.projects.value = [];
    controller.rows.value = [];
    controller.showSetupChecklist.value = true;
    const host = mountPage();

    expect(
      host.querySelector('[data-testid="setup-checklist"]')?.textContent,
    ).toContain("root@dopbase.com");
  });

  it("starts the first project from the setup steps", async () => {
    controller.projects.value = [];
    controller.rows.value = [];
    controller.showSetupChecklist.value = true;
    const host = mountPage();

    host
      .querySelector<HTMLButtonElement>(
        '[data-testid="setup-checklist"] [data-testid="new-project"]',
      )!
      .click();
    await nextTick();

    expect(controller.nameDialog.value).toEqual({ kind: "new-project" });
  });

  it("names the single sign-on provider once it's set up", () => {
    controller.projects.value = [];
    controller.rows.value = [];
    controller.showSetupChecklist.value = true;
    controller.signInMethods.value = {
      password: true,
      passwordForm: true,
      sso: { name: "Google" },
      cliBrowser: true,
    };
    const host = mountPage();

    const signIn = host.querySelector('[data-testid="setup-sign-in"]');
    expect(signIn?.textContent).toContain("Passwords and Google.");
    expect(signIn?.textContent).not.toContain("Add single sign-on");
  });

  it("tells everyone else to ask for access", () => {
    controller.projects.value = [];
    controller.rows.value = [];
    controller.canCreateProjects.value = false;
    const host = mountPage();

    expect(host.textContent).toContain("No projects shared with you");
    expect(host.textContent).not.toContain("vault project create");
    expect(button("New project")).toBeUndefined();
  });
});

async function choose(menuLabel: string, item: string): Promise<void> {
  document
    .querySelector<HTMLButtonElement>(`button[aria-label="${menuLabel}"]`)!
    .click();
  await nextTick();
  Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
    .find((candidate) => candidate.textContent?.trim() === item)!
    .click();
  await nextTick();
}

describe("Projects page menus and dialogs", () => {
  it.each([
    ["New environment", { kind: "new-environment", project: payments }],
    ["Rename", { kind: "rename-project", project: payments }],
  ])("opens %s from a project's menu", async (item, dialog) => {
    mountPage();

    await choose("Actions for payments", item);

    expect(controller.nameDialog.value).toEqual(dialog);
  });

  it("opens a project's access from its menu", async () => {
    mountPage();

    await choose("Actions for payments", "Access");

    expect(controller.openProjectAccess).toHaveBeenCalledWith(payments);
  });

  it("starts deleting a project from its menu", async () => {
    mountPage();

    await choose("Actions for payments", "Delete project");

    expect(controller.startDelete).toHaveBeenCalledWith({
      kind: "project",
      project: payments,
    });
  });

  it("opens an environment from its menu", async () => {
    mountPage();

    await choose("Actions for payments / prod", "Open secrets");

    expect(controller.openEnvironment).toHaveBeenCalledWith(prod);
  });

  it("renames an environment from its menu", async () => {
    mountPage();

    await choose("Actions for payments / prod", "Rename");

    expect(controller.nameDialog.value).toEqual({
      kind: "rename-environment",
      environment: prod,
    });
  });

  it("starts deleting an environment from its menu", async () => {
    mountPage();

    await choose("Actions for payments / prod", "Delete environment");

    expect(controller.startDelete).toHaveBeenCalledWith({
      kind: "environment",
      environment: prod,
    });
  });

  it("closes the name dialog from Cancel", async () => {
    controller.nameDialog.value = { kind: "new-project" };
    mountPage();
    await nextTick();

    button("Cancel")?.click();
    await nextTick();

    expect(controller.nameDialog.value).toBeNull();
  });

  it.each([
    [
      "an environment",
      { kind: "environment", environment: { id: "env_1", name: "prod" } },
      /'prod' permanently removes its secrets/,
    ],
    [
      "a project",
      { kind: "project", project: { id: "prj_1", name: "payments" } },
      /'payments' permanently removes it with all environments/,
    ],
  ])("words the delete dialog for %s", async (_, target, wording) => {
    (controller.deleting as unknown as { value: unknown }).value = target;
    mountPage();
    await nextTick();

    expect(document.body.textContent).toMatch(wording);
  });

  it("cancels a delete from Cancel", async () => {
    (controller.deleting as unknown as { value: unknown }).value = {
      kind: "environment",
      environment: { id: "env_1", name: "prod" },
    };
    mountPage();
    await nextTick();

    button("Cancel")?.click();

    expect(controller.cancelDelete).toHaveBeenCalledTimes(1);
  });

  it("shows a skeleton while the projects load", () => {
    controller.projects.value = null;
    const host = mountPage();

    expect(
      host.querySelector('[data-testid="projects-skeleton"]'),
    ).not.toBeNull();
  });

  it("loads again from Try again after a failure", () => {
    controller.projects.value = null;
    controller.loadError.value = "Could not load projects.";
    const host = mountPage();

    button("Try again")?.click();

    expect(controller.load).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="projects-skeleton"]')).toBeNull();
  });

  const searchRow = {
    project: { id: "prj_2", name: "search", createdAt: "", updatedAt: "" },
    environmentCount: 1,
    expanded: false,
    environments: [],
    hiddenCount: 0,
    canManage: false,
  };

  it("counts a single environment in the singular", () => {
    controller.rows.value = [searchRow];
    mountPage();

    const toggle = Array.from(
      document.querySelectorAll("button[aria-expanded]"),
    ).find((candidate) => candidate.textContent?.includes("search"));
    expect(toggle?.textContent).toMatch(/1 environment(?!s)/);
  });

  it("hides the menu of a project you can't manage", () => {
    controller.rows.value = [searchRow];
    const host = mountPage();

    expect(
      host.querySelector('button[aria-label="Actions for search"]'),
    ).toBeNull();
  });
});

describe("Projects page with its controller", () => {
  it("shows each environment's access level", async () => {
    real.on = true;
    vi.mocked(projectsApi.listProjects).mockResolvedValue([payments]);
    vi.mocked(environmentsApi.listEnvironments).mockResolvedValue([
      { ...prod, level: "metadata" },
    ]);
    const host = mountPage();

    await vi.waitFor(() =>
      expect(
        host.querySelector('[data-testid="project-tree"]')?.textContent,
      ).toContain("Names only"),
    );
  });
});
