import { createApp, h, nextTick } from "vue";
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
  app.mount(host);
  try {
    await vi.waitFor(() =>
      expect(host.querySelectorAll("option")).toHaveLength(2),
    );
    const select = host.querySelector("select")!;
    select.value = child.id;
    select.dispatchEvent(new Event("change"));
    await nextTick();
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
      expect(select.selectedOptions[0]?.textContent?.trim()).toBe("/web/sql"),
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
  }
});
