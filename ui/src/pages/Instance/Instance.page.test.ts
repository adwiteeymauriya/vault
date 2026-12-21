/* eslint-disable vue/one-component-per-file */
import { createApp, defineComponent, h } from "vue";
import { freshPinia } from "~/tests/pinia";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import * as instanceApi from "~/services/instance.api";
import * as backupsApi from "~/services/backups.api";
import { copyText } from "~/utils/clipboard";
import { POLL_INTERVAL_MS, RESET_PHRASE } from "./Instance.controller";
import { settle, signInAs } from "~/tests/people";

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("~/services/instance.api");
vi.mock("~/services/backups.api");
vi.mock("~/utils/clipboard");
vi.mock("~/utils/download");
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

import InstancePage from "./Instance.page.vue";

const ok = (id: string, title: string, value: string | null = null) => ({
  id,
  status: "ok" as const,
  title,
  detail: `${title}.`,
  value,
  fixPath: null,
  lastRunAt: "2026-08-28T11:59:50Z",
});

const passing = [
  ok("database.ping", "Database answers", "3 ms"),
  ok("master_key.file", "Master key matches the database"),
  ok("audit.chain", "Audit log chain is intact", "1,284 events"),
];

const base: instanceApi.StatusResponse = {
  version: "0.2.0",
  uptimeSeconds: 532_800,
  initializationState: "ready",
  platform: { os: "linux", arch: "x86_64" },
  projects: 4,
  environments: 9,
  secrets: 51,
  humanUsers: 7,
  aiAgents: 3,
  activeRunnerTokens: 3,
  activeAgentTokens: 5,
  backups: 4,
  summary: {
    critical: 0,
    warnings: 0,
    tips: 0,
    passed: 3,
    checkedAt: new Date().toISOString(),
  },
  checks: passing,
  health: {
    database: { status: "ok", pingMs: 3, sizeBytes: 50_331_648 },
    masterKey: { status: "ok", file: "matches" },
    disk: { usedBytes: Math.round(2.1 * 1024 ** 3) },
    auditLog: {
      status: "ok",
      events: 1284,
      intact: true,
      checkedAt: new Date().toISOString(),
    },
  },
  activity: {
    hours: [],
    secretReads: {
      total: 1204,
      hourly: Array(24).fill(2),
      runnerTokens: 3,
      people: 2,
      aiAgents: 0,
    },
    failedSignIns: { total: 0, hourly: [], accounts: [], addresses: [] },
    rateLimited: { total: 0, hourly: [] },
    activeSessions: { browser: 2, cli: 2 },
  },
  latestRelease: null,
  observedAt: new Date().toISOString(),
};

const needsAttention: instanceApi.StatusResponse = {
  ...base,
  summary: { ...base.summary!, critical: 1, tips: 1 },
  checks: [
    {
      ...ok("backup.age", "No backup in 12 days"),
      status: "crit",
      fixPath: "/backups",
    },
    {
      ...ok("audit.retention", "The audit log has no size limit"),
      status: "tip",
      fixPath: "https://docs.dopbase.com/cli/serve#configuration-files",
    },
    ...passing,
  ],
};

const keyChanged: instanceApi.StatusResponse = {
  ...base,
  summary: { ...base.summary!, critical: 1 },
  checks: [
    {
      ...ok("master_key.file", "The key file no longer matches the key in use"),
      status: "crit",
      fixPath: "/backups",
    },
    ...passing.filter((check) => check.id !== "master_key.file"),
  ],
  health: { ...base.health!, masterKey: { status: "crit", file: "changed" } },
};

let app: ReturnType<typeof createApp> | null = null;

const RouterLinkStub = defineComponent({
  props: { to: { type: [Object, String], required: true } },
  setup(_, { slots, attrs }) {
    return () => h("a", { ...attrs, href: "#" }, slots.default?.());
  },
});

async function mountPage(
  status: instanceApi.StatusResponse,
): Promise<HTMLElement> {
  vi.mocked(instanceApi.fetchStatus).mockResolvedValue(status);
  const host = document.createElement("div");
  document.body.append(host);
  app = createApp({ render: () => h(InstancePage) });
  app.component("RouterLink", RouterLinkStub);
  app.mount(host);
  await settle();
  return host;
}

function find(host: HTMLElement, id: string): HTMLElement | null {
  return host.querySelector(`[data-testid="${id}"]`);
}

beforeEach(() => {
  freshPinia();
});

afterEach(() => {
  app?.unmount();
  app = null;
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("Status page", () => {
  it("puts the attention count and the server line in the banner", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage(needsAttention);

    const banner = find(host, "status-banner")!;
    expect(banner.dataset.tone).toBe("crit");
    expect(banner.textContent).toContain("2 things need attention");
    expect(banner.textContent).toContain("Vault 0.2.0 · up 6d 4h");
  });

  it("badges each failing check with its severity", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage(needsAttention);

    expect(find(host, "check-backup.age")?.textContent).toContain("Critical");
    expect(find(host, "check-audit.retention")?.textContent).toContain("Tip");
  });

  it("hides a fix the viewer can't use and keeps the docs fix", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage(needsAttention);

    expect(find(host, "fix-backup.age")).toBeNull();
    expect(find(host, "fix-audit.retention")).not.toBeNull();
  });

  it("folds the passing checks until asked", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage(needsAttention);

    expect(find(host, "checks")?.textContent).toContain("3 checks passed");
    expect(find(host, "passed-database.ping")).toBeNull();

    find(host, "toggle-passed")!.click();
    await settle();
    expect(find(host, "passed-database.ping")?.textContent).toContain("3 ms");
  });

  it("shows the fix to someone who can use it", async () => {
    signInAs(["instance.view", "instance.backup"]);
    const host = await mountPage(needsAttention);

    expect(find(host, "fix-backup.age")?.textContent).toContain(
      "Create backup",
    );
  });

  it("lists every passed check unfolded when all pass", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage(base);

    expect(find(host, "passed-audit.chain")?.textContent).toContain(
      "1,284 events",
    );
    expect(find(host, "toggle-passed")).toBeNull();
  });

  it("leads with the key file and links how to fix it", async () => {
    signInAs([], { adminId: "usr_root", role: "root" });
    const host = await mountPage(keyChanged);

    const banner = find(host, "status-banner")!;
    expect(banner.textContent).toContain("The master key file changed on disk");
    expect(
      banner.querySelector(
        'a[href="https://docs.dopbase.com/self-hosting/encryption-keys"]',
      ),
    ).not.toBeNull();
  });

  it("links the key docs only when the key file is the problem", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage(needsAttention);

    expect(
      find(host, "status-banner")!.querySelector(
        'a[href="https://docs.dopbase.com/self-hosting/encryption-keys"]',
      ),
    ).toBeNull();
  });

  it("keeps the factory reset folded until asked", async () => {
    signInAs([], { adminId: "usr_root", role: "root" });
    const host = await mountPage(base);

    expect(find(host, "factory-reset")?.textContent).toContain(
      "Show reset steps",
    );
    expect(find(host, "factory-reset-submit")).toBeNull();

    find(host, "toggle-reset")!.click();
    await settle();
    expect(find(host, "factory-reset-submit")).not.toBeNull();
  });

  it("shows each stored count beside its label", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage(base);

    const stored = [
      ...find(host, "instance-content")!.querySelectorAll("dl > div"),
    ].map((item) => [
      item.querySelector("dt")?.textContent?.trim(),
      item.querySelector("dd")?.textContent?.trim(),
    ]);
    expect(stored).toContainEqual(["Secrets", "51"]);
    expect(stored).toContainEqual(["AI agent tokens", "5"]);
  });

  it("says Copied once the diagnostics are copied", async () => {
    signInAs(["instance.view"]);
    vi.mocked(copyText).mockResolvedValue(true);
    const host = await mountPage(base);

    find(host, "copy-diagnostics")!.click();
    await settle();

    expect(find(host, "copy-diagnostics")?.textContent).toContain("Copied");
  });

  it("says why running the checks again failed", async () => {
    signInAs(["instance.view"]);
    vi.mocked(instanceApi.runStatusChecks).mockRejectedValue(
      new Error("Server busy."),
    );
    const host = await mountPage(base);

    find(host, "run-checks")!.click();
    await settle();

    expect(find(host, "run-error")?.textContent).toContain("Server busy.");
  });

  it("says when the status could not load", async () => {
    signInAs([]);
    vi.mocked(instanceApi.fetchStatus).mockRejectedValue(new Error("down"));
    const host = document.createElement("div");
    document.body.append(host);
    app = createApp({ render: () => h(InstancePage) });
    app.component("RouterLink", RouterLinkStub);
    app.mount(host);
    await settle();

    expect(host.textContent).toContain("Could not load the instance status.");
    expect(host.textContent).not.toContain("Status unavailable.");
  });

  it("keeps the last results when a refresh fails", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    try {
      signInAs(["instance.view"]);
      const host = await mountPage(base);
      vi.mocked(instanceApi.fetchStatus).mockRejectedValue(new Error("down"));

      vi.advanceTimersByTime(POLL_INTERVAL_MS);
      await settle();
      await settle();

      expect(find(host, "stale-status")?.textContent).toContain(
        "Couldn't refresh.",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("says a single passed check in the singular", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage({
      ...needsAttention,
      checks: needsAttention.checks!.slice(0, 3),
    });

    const count = find(host, "toggle-passed")!.previousElementSibling!;
    expect(count.textContent!.replace(/\s+/g, " ").trim()).toBe(
      "1 check passed",
    );
  });

  it("opens a docs fix in a new tab", async () => {
    signInAs(["instance.view"]);
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    onTestFinished(() => open.mockRestore());
    const host = await mountPage(needsAttention);

    find(host, "fix-audit.retention")!.click();
    await settle();

    expect(open).toHaveBeenCalledExactlyOnceWith(
      "https://docs.dopbase.com/cli/serve#configuration-files",
      "_blank",
      "noopener",
    );
  });

  it("shows the failed sign-in count in the tile", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage({
      ...base,
      activity: {
        ...base.activity!,
        failedSignIns: {
          total: 2048,
          hourly: [],
          accounts: ["root@dopbase.com"],
          addresses: [],
        },
      },
    });

    const tile = find(host, "activity-failedSignIns")!;
    expect(tile.querySelector("dd > span")?.textContent?.trim()).toBe("2,048");
  });

  it("shows the release badge when every check passes", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage({
      ...base,
      latestRelease: {
        version: "v0.2.0",
        updateAvailable: false,
        url: "https://github.com/dopbase/dopbase/releases/tag/v0.2.0",
        checkedAt: new Date().toISOString(),
      },
    });

    expect(find(host, "release-badge")?.textContent).toContain(
      "latest version",
    );
  });

  it("says when no checks have run", async () => {
    signInAs(["instance.view"]);
    const host = await mountPage({
      ...base,
      summary: { ...base.summary!, passed: 0 },
      checks: [],
    });

    expect(host.textContent).toContain("No checks have run yet.");
  });

  it("downloads the key in use for root", async () => {
    signInAs([], { adminId: "usr_root", role: "root" });
    vi.mocked(backupsApi.downloadMasterKeyBlob).mockResolvedValue(
      new Blob(["key"]),
    );
    const host = await mountPage(keyChanged);

    find(host, "fix-master_key.file")!.click();
    await settle();

    expect(find(host, "master-key-message")?.textContent).toContain(
      "Master key downloaded.",
    );
  });

  async function submitReset(host: HTMLElement): Promise<HTMLElement> {
    find(host, "toggle-reset")!.click();
    await settle();
    const section = find(host, "factory-reset")!;
    const box = section.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )!;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    for (const [name, value] of [
      ["resetConfirmation", RESET_PHRASE],
      ["resetPassword", "hunter2-test"],
    ]) {
      const input = section.querySelector<HTMLInputElement>(
        `input[name="${name}"]`,
      )!;
      input.value = value!;
      input.dispatchEvent(new Event("input"));
    }
    await settle();
    find(host, "factory-reset-submit")!.click();
    await settle();
    return section;
  }

  it("sends the factory reset with what was typed", async () => {
    signInAs([], { adminId: "usr_root", role: "root" });
    vi.mocked(instanceApi.factoryReset).mockResolvedValue(undefined as never);
    const host = await mountPage(base);

    await submitReset(host);

    expect(instanceApi.factoryReset).toHaveBeenCalledExactlyOnceWith(
      "hunter2-test",
      RESET_PHRASE,
      true,
    );
  });

  it("says when the factory reset was refused", async () => {
    signInAs([], { adminId: "usr_root", role: "root" });
    vi.mocked(instanceApi.factoryReset).mockRejectedValue(new Error("no"));
    const host = await mountPage(base);

    const section = await submitReset(host);

    expect(section.textContent).toContain("Factory reset was not completed.");
  });

  it("drops the root-only card once the reset is done", async () => {
    signInAs([], { adminId: "usr_root", role: "root" });
    vi.mocked(instanceApi.factoryReset).mockResolvedValue(undefined as never);
    const host = await mountPage(base);

    await submitReset(host);

    // The local session is gone, so the root-only card goes with it.
    expect(find(host, "factory-reset")).toBeNull();
  });
});
