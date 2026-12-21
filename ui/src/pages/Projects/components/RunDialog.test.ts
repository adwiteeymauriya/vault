import { createApp, defineComponent, h, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as tokensApi from "~/services/tokens.api";
import type { RunnerToken } from "~/services/tokens.api";
import type { Environment } from "~/services";
import { installQueryLayer } from "~/tests/pinia";

vi.mock("~/services/tokens.api");

import RunDialog from "./RunDialog.vue";

const prod: Environment = {
  id: "env_482731",
  projectId: "prj_1",
  projectName: "payments",
  name: "prod",
  createdAt: "",
  updatedAt: "",
};

function token(overrides: Partial<RunnerToken> = {}): RunnerToken {
  return {
    id: "tok_1",
    environmentId: "env_482731",
    name: "deploy-prod",
    createdAt: "2026-10-01T00:00:00Z",
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

/** Renders a link and emits clicks, without a router. */
const RouterLinkStub = defineComponent({
  props: { to: { type: Object, required: true } },
  emits: ["click"],
  setup(props, { slots, emit }) {
    return () =>
      h(
        "a",
        {
          "data-to": JSON.stringify(props.to),
          onClick: () => emit("click"),
        },
        slots.default?.(),
      );
  },
});

let app: ReturnType<typeof createApp> | null = null;
const onClose = vi.fn();

function mountDialog(canManage: boolean): void {
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp(() =>
    h(RunDialog, {
      open: true,
      projectName: "payments",
      environment: prod,
      canManage,
      onClose,
    }),
  );
  app.component("RouterLink", RouterLinkStub);
  installQueryLayer(app);
  app.mount(host);
}

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.trim() === text,
  );
}

beforeEach(() => {
  vi.mocked(tokensApi.listTokens).mockResolvedValue([]);
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("RunDialog", () => {
  const command = () =>
    document.querySelector('[data-testid="run-command"]')?.textContent;

  it("shows the CLI command first", async () => {
    mountDialog(false);
    await nextTick();
    expect(command()).toContain("vault run payments/prod");
  });

  it("shows the Docker command once Docker is picked", async () => {
    mountDialog(false);
    await nextTick();
    button("Docker")!.click();
    await nextTick();
    expect(command()).toContain("docker run");
  });

  it("shows the default-environment tip only for the CLI", async () => {
    mountDialog(false);
    await nextTick();
    expect(document.body.textContent).toContain(
      "vault env default payments/prod",
    );

    button("Docker")!.click();
    await nextTick();
    expect(document.body.textContent).not.toContain("vault env default");
  });

  it("closes from Done", async () => {
    mountDialog(false);
    await nextTick();
    button("Done")!.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes on Escape", async () => {
    mountDialog(false);
    await nextTick();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("offers to create a runner token when there is none", async () => {
    mountDialog(true);
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("No runner token here yet"),
    );
    const link = Array.from(document.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("Create one"),
    )!;
    expect(JSON.parse(link.dataset.to!)).toEqual({
      name: "environment-tokens",
      params: { projectRef: "payments", environmentName: "prod" },
    });
    link.click();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("summarizes the deploy token and links to manage it", async () => {
    vi.mocked(tokensApi.listTokens).mockResolvedValue([token()]);
    mountDialog(true);
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-testid="deploy-token-summary"]')
          ?.textContent,
      ).toContain("Not used yet. Never expires."),
    );
    Array.from(document.querySelectorAll("a"))
      .find((a) => a.textContent?.includes("Manage tokens"))!
      .click();
    expect(onClose).toHaveBeenCalledOnce();
  });
});
