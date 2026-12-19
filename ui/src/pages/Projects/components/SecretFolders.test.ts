import { createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { it, expect, vi } from "vitest";
import SecretFolders from "./SecretFolders.vue";
import { apiRequest } from "~/services/http.client";

vi.mock("~/services/http.client", () => ({ apiRequest: vi.fn() }));

it("targets the selected folder and keeps its ID through a rename", async () => {
  const root = { id: "env_123456", path: "/", level: "manage" };
  const child = { id: "fld_abc", path: "/web/db", level: "manage" };
  const mock = vi.mocked(apiRequest);
  mock
    .mockResolvedValueOnce({ message: "ok", data: [root, child] })
    .mockResolvedValueOnce({ message: "ok", data: { id: child.id } })
    .mockResolvedValueOnce({
      message: "ok",
      data: [root, { ...child, path: "/web/sql" }],
    });
  const host = document.createElement("div");
  const app = createApp({
    render: () =>
      h(
        SecretFolders,
        {
          environment: {
            id: root.id,
            name: "dev",
            projectId: "prj",
            projectName: "billing",
            createdAt: "",
            updatedAt: "",
            level: "manage",
          },
        },
        {
          default: ({ folder }: { folder: typeof child }) =>
            h("output", folder.id),
        },
      ),
  });
  document.body.append(host);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        name: "environment",
        path: "/projects/:projectRef/:environmentName/:folder*/secrets",
        component: SecretFolders,
      },
    ],
  });
  await router.push("/projects/billing/dev/secrets");
  app.use(router);
  app.mount(host);
  try {
    const trigger = host.querySelector<HTMLButtonElement>(
      '[data-testid="folder-switcher"]',
    )!;
    trigger.click();
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(
        2,
      ),
    );
    const items = document.querySelectorAll<HTMLButtonElement>(
      '[role="menuitemradio"]',
    );
    expect(items[0].getAttribute("aria-checked")).toBe("true");
    items[1].click();
    await nextTick();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await vi.waitFor(() => expect(trigger.textContent).toContain("/web/db"));
    expect(router.currentRoute.value.path).toBe(
      "/projects/billing/dev/web/db/secrets",
    );
    expect(host.querySelector("output")?.textContent).toBe(child.id);
    Array.from(host.querySelectorAll("button"))
      .find((b) => b.textContent?.includes("Rename"))!
      .click();
    await nextTick();
    const input = host.querySelector("input")!;
    input.value = "/web/sql";
    input.dispatchEvent(new Event("input"));
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() =>
      expect(trigger.textContent?.trim()).toBe("/web/sql"),
    );
    expect(router.currentRoute.value.path).toBe(
      "/projects/billing/dev/web/sql/secrets",
    );
    expect(mock).toHaveBeenCalledWith(
      "/api/v1/environments/env_123456/folders",
      { method: "POST", body: { op: "move", path: "/web/db", to: "/web/sql" } },
    );
    expect(host.querySelector("output")?.textContent).toBe(child.id);
    expect(host.querySelector("code")?.textContent?.trim()).toBe(
      "billing/dev/web/sql",
    );
  } finally {
    app.unmount();
    host.remove();
  }
});
