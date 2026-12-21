import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { freshPinia } from "~/tests/pinia";
import {
  POLL_INTERVAL_MS,
  RESET_PHRASE,
  useInstanceController,
} from "./Instance.controller";
import * as instanceApi from "~/services/instance.api";
import * as backupsApi from "~/services/backups.api";
import { saveBlob } from "~/utils/download";
import { copyText } from "~/utils/clipboard";
import { ApiError } from "~/services/http.client";
import { mountController } from "~/tests/mount-controller";
import { useAuthStore } from "~/stores/auth.store";
import { settle, signInAs } from "~/tests/people";

const routerPush = vi.hoisted(() => vi.fn());

vi.mock("vue-router", () => ({
  useRouter: () => ({ push: routerPush }),
}));

vi.mock("~/services/instance.api");
vi.mock("~/services/backups.api");
vi.mock("~/utils/download");
vi.mock("~/utils/clipboard");

const check = (
  id: string,
  status: instanceApi.CheckStatus,
  title: string,
  extra: Partial<instanceApi.StatusCheck> = {},
): instanceApi.StatusCheck => ({
  id,
  status,
  title,
  detail: `${title} detail`,
  value: null,
  fixPath: null,
  lastRunAt: "2026-08-28T11:59:50Z",
  ...extra,
});

const passingChecks = [
  check("database.ping", "ok", "Database answers", { value: "3 ms" }),
  check("master_key.file", "ok", "Master key matches the database"),
  check("audit.chain", "ok", "Audit log chain is intact", {
    value: "1,284 events",
  }),
];

/** State A: one critical, two warnings and a tip. */
const mockStatus: instanceApi.StatusResponse = {
  version: "0.1.0",
  uptimeSeconds: 8100, // 2h 15m
  initializationState: "ready",
  platform: { os: "linux", arch: "x86_64" },
  projects: 3,
  environments: 6,
  secrets: 12,
  humanUsers: 2,
  aiAgents: 1,
  activeRunnerTokens: 2,
  activeAgentTokens: 1,
  backups: 4,
  summary: {
    critical: 1,
    warnings: 2,
    tips: 1,
    passed: 3,
    checkedAt: "2026-08-28T11:59:50Z",
  },
  checks: [
    check("backup.age", "crit", "No backup in 12 days", {
      fixPath: "/backups",
    }),
    check("tokens.expiring", "warn", "3 tokens expire this week", {
      fixPath: "/projects/p/prj_1/e/env_1/tokens",
    }),
    check("backup.offsite", "warn", "The latest backup was never downloaded", {
      fixPath: "/backups",
    }),
    check("audit.retention", "tip", "The audit log has no size limit", {
      fixPath: "https://docs.dopbase.com/cli/serve#configuration-files",
    }),
    ...passingChecks,
  ],
  health: {
    database: { status: "ok", pingMs: 3.2, sizeBytes: 50_331_648 },
    masterKey: { status: "ok", file: "matches" },
    disk: { usedBytes: Math.round(2.1 * 1024 ** 3) },
    auditLog: {
      status: "ok",
      events: 1284,
      intact: true,
      checkedAt: "2026-08-28T11:58:00Z",
    },
  },
  activity: {
    hours: [],
    secretReads: {
      total: 1204,
      hourly: Array.from({ length: 24 }, (_, hour) => hour),
      runnerTokens: 3,
      people: 2,
      aiAgents: 0,
    },
    failedSignIns: {
      total: 3,
      hourly: [],
      accounts: ["root@dopbase.com"],
      addresses: ["203.0.113.7"],
    },
    rateLimited: { total: 0, hourly: [] },
    activeSessions: { browser: 2, cli: 2 },
  },
  latestRelease: {
    version: "v0.3.1",
    updateAvailable: true,
    url: "https://github.com/dopbase/dopbase/releases/tag/v0.3.1",
    checkedAt: "2026-08-28T06:00:00Z",
  },
  observedAt: "2026-08-28T12:00:00Z",
};

/** State B: every check passes. */
const allGood: instanceApi.StatusResponse = {
  ...mockStatus,
  summary: { ...mockStatus.summary!, critical: 0, warnings: 0, tips: 0 },
  checks: passingChecks,
  latestRelease: { ...mockStatus.latestRelease!, updateAvailable: false },
};

/** State C: the key file on disk changed. */
const keyChanged: instanceApi.StatusResponse = {
  ...mockStatus,
  summary: { ...mockStatus.summary!, critical: 1, warnings: 0, tips: 0 },
  checks: [
    check(
      "master_key.file",
      "crit",
      "The key file no longer matches the key in use",
      { fixPath: "/backups" },
    ),
    ...passingChecks.filter((item) => item.id !== "master_key.file"),
  ],
  health: {
    ...mockStatus.health!,
    masterKey: { status: "crit", file: "changed" },
  },
};

async function mounted() {
  const { controller } = mountController(useInstanceController);
  await settle();
  return controller;
}

beforeEach(() => {
  freshPinia();
  vi.clearAllMocks();
  vi.mocked(instanceApi.fetchStatus).mockResolvedValue(mockStatus);
});

describe("useInstanceController", () => {
  it("loads status on mount and dates the boot back from the observed time", async () => {
    signInAs([]);
    const c = await mounted();

    expect(instanceApi.fetchStatus).toHaveBeenCalledTimes(1);
    expect(c.formattedUptime.value).toBe("2h 15m");
    expect(c.bootTime.value).toBe("2026-08-28T09:45:00.000Z");
  });

  it("shows the last results at once when you come back to Status", async () => {
    signInAs([]);
    const first = mountController(useInstanceController);
    await settle();
    first.unmount();

    const { controller: again } = mountController(useInstanceController);

    expect(again.status.value).toEqual(mockStatus);
    expect(again.loading.value).toBe(false);
    await settle();
    expect(instanceApi.fetchStatus).toHaveBeenCalledTimes(1);
  });

  it("shows a dash for a count the server couldn't read", async () => {
    signInAs([]);
    vi.mocked(instanceApi.fetchStatus).mockResolvedValueOnce({
      ...mockStatus,
      activeAgentTokens: null,
    });
    const c = await mounted();

    expect(
      c.counts.value.find((item) => item.label === "AI agent tokens")?.value,
    ).toBe("—");
  });

  it("lists only the counts the status API returns", async () => {
    signInAs([]);
    const c = await mounted();

    expect(
      c.counts.value.map(({ label, value }) => ({ label, value })),
    ).toEqual([
      { label: "Projects", value: 3 },
      { label: "Environments", value: 6 },
      { label: "Secrets", value: 12 },
      { label: "People", value: 2 },
      { label: "AI agents", value: 1 },
      { label: "Runner tokens", value: 2 },
      { label: "AI agent tokens", value: 1 },
      { label: "Backups", value: 4 },
    ]);
  });

  it("explains the account and token counts", async () => {
    signInAs([]);
    const c = await mounted();

    expect(
      c.counts.value.filter((item) => item.hint).map((item) => item.label),
    ).toEqual(["People", "AI agents", "Runner tokens", "AI agent tokens"]);
  });

  describe("banner", () => {
    it("counts what needs attention", async () => {
      signInAs(["instance.view"]);
      const c = await mounted();

      expect(c.banner.value).toMatchObject({
        tone: "crit",
        title: "4 things need attention",
        keyProblem: false,
      });
      expect(c.banner.value?.detail).toMatch(
        /^1 critical, 2 warnings and 1 tip\. 3 other checks passed\. Checked /,
      );
    });

    it("names the version and uptime beside it", async () => {
      signInAs(["instance.view"]);
      const c = await mounted();

      expect(c.serverLine.value).toBe("Vault 0.1.0 · up 2h 15m");
    });

    it("offers the new release", async () => {
      signInAs(["instance.view"]);
      const c = await mounted();

      expect(c.releaseBadge.value).toEqual({
        tone: "accent",
        text: "0.3.1 is out",
      });
    });

    it("is calm when every check passes", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue(allGood);
      const c = await mounted();

      expect(c.banner.value).toMatchObject({
        tone: "ok",
        title: "Everything looks good",
      });
      expect(c.banner.value?.detail).toMatch(/^All 3 checks passed\. /);
    });

    it("says the server runs the latest version", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue(allGood);
      const c = await mounted();

      expect(c.releaseBadge.value).toEqual({
        tone: "ok",
        text: "latest version",
      });
    });

    it("shows no release badge when the server didn't look for one", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        latestRelease: null,
      });
      const c = await mounted();

      expect(c.releaseBadge.value).toBeNull();
    });

    it("leads with the key file when it no longer matches", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue(keyChanged);
      const c = await mounted();

      expect(c.banner.value).toMatchObject({
        tone: "crit",
        title: "The master key file changed on disk",
        keyProblem: true,
      });
    });

    it("is left out for viewers without instance.view", async () => {
      signInAs([]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        summary: null,
        checks: null,
        health: null,
        activity: null,
        latestRelease: null,
      });
      const c = await mounted();

      expect(c.banner.value).toBeNull();
      expect(c.hasChecks.value).toBe(false);
      expect(c.healthCards.value).toEqual([]);
      expect(c.activityTiles.value).toEqual([]);
    });
  });

  it("reads the four health cards", async () => {
    signInAs(["instance.view"]);
    const c = await mounted();

    expect(
      c.healthCards.value.map(({ label, value, badge, detail }) => ({
        label,
        value,
        badge: badge?.text,
        detail,
      })),
    ).toEqual([
      {
        label: "Database",
        value: "Healthy",
        badge: "ok",
        detail: "Latency under 5 ms · 48 MB",
      },
      {
        label: "Master key",
        value: "Verified",
        badge: "ok",
        detail: "Matches this database",
      },
      {
        label: "Disk usage",
        value: "2.1 GB",
        badge: undefined,
        detail: "Storage used",
      },
      {
        label: "Audit log",
        value: "Intact",
        badge: "ok",
        detail: expect.stringMatching(/^Chain checked /),
      },
    ]);
  });

  it("marks the key card at risk when the file changed", async () => {
    signInAs(["instance.view"]);
    vi.mocked(instanceApi.fetchStatus).mockResolvedValue(keyChanged);
    const c = await mounted();

    expect(
      c.healthCards.value.find((card) => card.id === "masterKey"),
    ).toMatchObject({
      value: "File changed",
      badge: { tone: "crit", text: "at risk" },
      detail: "Key in use still works",
    });
  });

  it("says Unknown when the data directory can't be read", async () => {
    signInAs(["instance.view"]);
    vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
      ...mockStatus,
      health: { ...mockStatus.health!, disk: null },
    });
    const c = await mounted();

    const disk = c.healthCards.value.find((card) => card.id === "disk");
    expect(disk).toMatchObject({
      value: "Unknown",
      detail: "Couldn't read the data directory",
    });
    expect(disk?.badge).toBeUndefined();
  });

  it("gives the exact latency once the database takes 5 ms or more", async () => {
    signInAs(["instance.view"]);
    vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
      ...mockStatus,
      health: {
        ...mockStatus.health!,
        database: { status: "warn", pingMs: 12.4, sizeBytes: 50_331_648 },
      },
    });
    const c = await mounted();

    const database = c.healthCards.value.find((card) => card.id === "database");
    expect(database?.detail).toBe("Latency 12 ms · 48 MB");
  });

  it("sums up the last 24 hours", async () => {
    signInAs(["instance.view"]);
    const c = await mounted();

    expect(
      c.activityTiles.value.map(({ label, value, detail }) => ({
        label,
        value,
        detail,
      })),
    ).toEqual([
      {
        label: "Secret reads",
        value: "1,204",
        detail: "By 3 runner tokens and 2 people",
      },
      {
        label: "Failed sign-ins",
        value: "3",
        detail: "All for root@dopbase.com, from 203.0.113.7",
      },
      {
        label: "Rate limited",
        value: "0",
        detail: "No client was slowed down",
      },
      {
        label: "Active sessions",
        value: "4",
        detail: "2 browser sessions, 2 CLI sessions",
      },
    ]);
    expect(c.activityTiles.value[0].hourly).toHaveLength(24);
  });

  it("names AI agents that read secrets apart from people", async () => {
    signInAs(["instance.view"]);
    vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
      ...mockStatus,
      activity: {
        ...mockStatus.activity!,
        secretReads: {
          total: 9,
          hourly: [],
          runnerTokens: 0,
          people: 0,
          aiAgents: 1,
        },
      },
    });
    const c = await mounted();

    expect(c.activityTiles.value[0].detail).toBe("By 1 AI agent");
  });

  it("splits failing checks from passing ones and folds the passing", async () => {
    signInAs(["instance.view"]);
    const c = await mounted();

    expect(c.attention.value.map((item) => item.id)).toEqual([
      "backup.age",
      "tokens.expiring",
      "backup.offsite",
      "audit.retention",
    ]);
    expect(c.passed.value.map((item) => item.id)).toEqual([
      "database.ping",
      "master_key.file",
      "audit.chain",
    ]);
    expect(c.showPassed.value).toBe(false);
  });

  it.each([
    { status: "crit" as const, label: "Critical", tone: "crit" },
    { status: "warn" as const, label: "Warning", tone: "warn" },
    { status: "tip" as const, label: "Tip", tone: "neutral" },
    { status: "ok" as const, label: "Passed", tone: "ok" },
  ])("badges a $status check as $label", async ({ status, label, tone }) => {
    signInAs(["instance.view"]);
    const c = await mounted();

    expect(c.severityLabel(status)).toBe(label);
    expect(c.severityTone(status)).toBe(tone);
  });

  describe("fix actions", () => {
    it("hide fixes the viewer can't use", async () => {
      signInAs(["instance.view"]);
      const c = await mounted();
      const [backup, tokens, offsite] = c.attention.value;

      expect(c.fixAction(backup)).toBeNull();
      expect(c.fixAction(offsite)).toBeNull();
      expect(c.fixAction(tokens)).toMatchObject({
        label: "Review tokens",
        kind: "route",
        to: "/projects/p/prj_1/e/env_1/tokens",
      });
    });

    it("link out for a check fixed outside the app", async () => {
      signInAs(["instance.view"]);
      const c = await mounted();
      const retention = c.attention.value[3];

      expect(c.fixAction(retention)).toEqual({
        label: "How to set it",
        icon: "external",
        kind: "external",
        to: "https://docs.dopbase.com/cli/serve#configuration-files",
      });
    });

    it("go to the page that fixes the check", async () => {
      signInAs(["instance.view", "instance.backup"]);
      const c = await mounted();
      const [backup] = c.attention.value;

      expect(c.fixAction(backup)).toMatchObject({
        label: "Create backup",
        to: "/backups",
      });
      await c.runFix(backup);
      expect(routerPush).toHaveBeenCalledWith("/backups");
    });

    it("hide the key download from an admin who can manage backups", async () => {
      signInAs(["instance.view", "instance.backup"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue(keyChanged);
      const c = await mounted();

      expect(c.fixAction(c.attention.value[0])).toBeNull();
    });

    it("download the key in use for root", async () => {
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue(keyChanged);
      signInAs([], { adminId: "usr_root", role: "root" });
      const key = new Blob(["key"]);
      vi.mocked(backupsApi.downloadMasterKeyBlob).mockResolvedValueOnce(key);
      const c = await mounted();
      const [keyCheck] = c.attention.value;

      expect(c.fixAction(keyCheck)).toMatchObject({
        label: "Download key in use",
        kind: "master-key",
      });
      await c.runFix(keyCheck);
      expect(saveBlob).toHaveBeenCalledWith(key, "master.key");
    });
  });

  describe("polling", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("asks again every 30 seconds", async () => {
      signInAs(["instance.view"]);
      mountController(useInstanceController);
      await vi.advanceTimersByTimeAsync(0);
      expect(instanceApi.fetchStatus).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      expect(instanceApi.fetchStatus).toHaveBeenCalledTimes(2);
    });

    it("keeps the last results when a poll fails", async () => {
      signInAs(["instance.view"]);
      const { controller: c } = mountController(useInstanceController);
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(instanceApi.fetchStatus).mockRejectedValueOnce(
        new Error("Network failed"),
      );

      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

      expect(c.status.value).toEqual(mockStatus);
      expect(c.loadError.value).toBeNull();
      expect(c.staleSince.value).toBe(mockStatus.observedAt);
    });

    it("drops a poll that was already out when Run checks was pressed", async () => {
      signInAs(["instance.view"]);
      const { controller: c } = mountController(useInstanceController);
      await vi.advanceTimersByTimeAsync(0);
      let answerPoll!: (status: instanceApi.StatusResponse) => void;
      vi.mocked(instanceApi.fetchStatus).mockReturnValueOnce(
        new Promise((resolve) => (answerPoll = resolve)),
      );
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      expect(c.loading.value).toBe(true);

      vi.mocked(instanceApi.runStatusChecks).mockResolvedValueOnce(allGood);
      await c.runChecks();
      answerPoll(mockStatus);
      await vi.advanceTimersByTimeAsync(0);

      expect(c.status.value).toEqual(allGood);
      expect(c.loading.value).toBe(false);
    });

    it("keeps a run error when an older poll answers after it", async () => {
      signInAs(["instance.view"]);
      const { controller: c } = mountController(useInstanceController);
      await vi.advanceTimersByTimeAsync(0);
      let answerPoll!: (status: instanceApi.StatusResponse) => void;
      vi.mocked(instanceApi.fetchStatus).mockReturnValueOnce(
        new Promise((resolve) => (answerPoll = resolve)),
      );
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);

      vi.mocked(instanceApi.runStatusChecks).mockRejectedValueOnce(
        new ApiError(429, {}, "Too many requests."),
      );
      await c.runChecks();
      answerPoll(allGood);
      await vi.advanceTimersByTimeAsync(0);

      expect(c.runError.value).toBe(
        "Checks just ran. Wait a few seconds and try again.",
      );
      expect(c.status.value).toEqual(mockStatus);
    });

    it("skips a tick while the last poll is still out", async () => {
      signInAs(["instance.view"]);
      mountController(useInstanceController);
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(instanceApi.fetchStatus).mockReturnValueOnce(
        new Promise(() => {}),
      );
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      expect(instanceApi.fetchStatus).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS);
      expect(instanceApi.fetchStatus).toHaveBeenCalledTimes(2);
    });

    it("stops when the page closes", async () => {
      signInAs(["instance.view"]);
      const { unmount } = mountController(useInstanceController);
      await vi.advanceTimersByTimeAsync(0);
      unmount();

      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2);
      expect(instanceApi.fetchStatus).toHaveBeenCalledTimes(1);
    });
  });

  describe("run checks", () => {
    it("shows the fresh results", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.runStatusChecks).mockResolvedValueOnce(allGood);
      const c = await mounted();

      await c.runChecks();

      expect(c.status.value).toEqual(allGood);
      expect(c.running.value).toBe(false);
      expect(c.runError.value).toBeNull();
    });

    it("explains the wait when checks just ran", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.runStatusChecks).mockRejectedValueOnce(
        new ApiError(429, {}, "Too many requests."),
      );
      const c = await mounted();

      await c.runChecks();

      expect(c.runError.value).toBe(
        "Checks just ran. Wait a few seconds and try again.",
      );
      expect(c.status.value).toEqual(mockStatus);
    });
  });

  it("writes a plain-text report of what the page shows", async () => {
    signInAs(["instance.view"]);
    const c = await mounted();

    const report = c.diagnosticsText();
    expect(report).toContain("Vault 0.1.0 on linux/x86_64, up 2h 15m");
    expect(report).toContain(
      "Checks: 1 critical, 2 warnings, 1 tips, 3 passed",
    );
    expect(report).toContain(
      "[crit] No backup in 12 days: No backup in 12 days detail",
    );
    expect(report).toContain("[ok] Database answers (3 ms)");
    expect(report).toContain("1204 secret reads, 3 failed sign-ins");
  });

  it("copies that report", async () => {
    signInAs(["instance.view"]);
    vi.mocked(copyText).mockResolvedValueOnce(true);
    const c = await mounted();

    await c.copyDiagnostics();

    expect(copyText).toHaveBeenCalledExactlyOnceWith(c.diagnosticsText());
  });

  it("handles a load error", async () => {
    signInAs([]);
    vi.mocked(instanceApi.fetchStatus).mockRejectedValueOnce(
      new Error("Network failed"),
    );
    const c = await mounted();

    expect(c.status.value).toBeNull();
    expect(c.loadError.value).toBe("Could not load the instance status.");
  });

  describe("master key download", () => {
    it("saves the key for root", async () => {
      signInAs([], { adminId: "usr_root", role: "root" });
      const key = new Blob(["key"]);
      vi.mocked(backupsApi.downloadMasterKeyBlob).mockResolvedValueOnce(key);
      const c = await mounted();

      await c.downloadMasterKey();

      expect(saveBlob).toHaveBeenCalledWith(key, "master.key");
      expect(c.masterKeyMessage.value?.tone).toBe("ok");
      expect(c.downloadingMasterKey.value).toBe(false);
    });

    it("is not offered to an admin, even one who can manage backups", async () => {
      signInAs(["instance.backup"]);
      const c = await mounted();

      expect(c.isRoot.value).toBe(false);
      await c.downloadMasterKey();

      expect(backupsApi.downloadMasterKeyBlob).not.toHaveBeenCalled();
      expect(saveBlob).not.toHaveBeenCalled();
    });

    it("says why the download failed", async () => {
      signInAs([], { adminId: "usr_root", role: "root" });
      vi.mocked(backupsApi.downloadMasterKeyBlob).mockRejectedValueOnce(
        new ApiError(500, {}, "The key could not be read."),
      );
      const c = await mounted();

      await c.downloadMasterKey();

      expect(saveBlob).not.toHaveBeenCalled();
      expect(c.masterKeyMessage.value).toEqual({
        text: "The key could not be read.",
        tone: "crit",
      });
    });
  });

  describe("factory reset", () => {
    it("stays off until the box is ticked, the phrase matches and a password is in", async () => {
      signInAs([], { adminId: "usr_root", role: "root" });
      const c = await mounted();

      expect(c.canReset.value).toBe(false);
      c.resetPassword.value = "rootpassword";
      c.resetConfirmation.value = "factory reset";
      c.resetAcknowledged.value = true;
      expect(c.canReset.value).toBe(false);

      await c.performReset();
      expect(instanceApi.factoryReset).not.toHaveBeenCalled();

      c.resetConfirmation.value = RESET_PHRASE;
      c.resetAcknowledged.value = false;
      expect(c.canReset.value).toBe(false);

      c.resetAcknowledged.value = true;
      expect(c.canReset.value).toBe(true);

      c.resetPassword.value = "";
      expect(c.canReset.value).toBe(false);
    });

    it("resets, signs out locally and goes to setup", async () => {
      signInAs([], { adminId: "usr_root", role: "root" });
      vi.mocked(instanceApi.factoryReset).mockResolvedValueOnce();
      const c = await mounted();
      c.resetPassword.value = "rootpassword";
      c.resetConfirmation.value = RESET_PHRASE;
      c.resetAcknowledged.value = true;

      await c.performReset();

      expect(instanceApi.factoryReset).toHaveBeenCalledWith(
        "rootpassword",
        RESET_PHRASE,
        true,
      );
      expect(c.resetComplete.value).toBe(true);
      expect(useAuthStore().isAuthenticated).toBe(false);
      expect(routerPush).toHaveBeenCalledWith({ name: "setup" });
    });

    it("keeps the form when the server refuses", async () => {
      signInAs([], { adminId: "usr_root", role: "root" });
      vi.mocked(instanceApi.factoryReset).mockRejectedValueOnce(
        new ApiError(403, {}, "Wrong password."),
      );
      const c = await mounted();
      c.resetPassword.value = "wrong";
      c.resetConfirmation.value = RESET_PHRASE;
      c.resetAcknowledged.value = true;

      await c.performReset();

      expect(c.resetError.value).toBe(
        "Factory reset was not completed. Check the password and the confirmation.",
      );
      expect(routerPush).not.toHaveBeenCalled();
    });

    it("never runs for someone who isn't root", async () => {
      signInAs(["instance.backup"]);
      const c = await mounted();
      c.resetPassword.value = "rootpassword";
      c.resetConfirmation.value = RESET_PHRASE;
      c.resetAcknowledged.value = true;

      expect(c.canReset.value).toBe(false);
      await c.performReset();
      expect(instanceApi.factoryReset).not.toHaveBeenCalled();
    });
  });

  describe("edge cases", () => {
    it("shows nothing before the first answer", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockReturnValue(new Promise(() => {}));
      const c = await mounted();

      expect(c.bootTime.value).toBeNull();
      expect(c.formattedUptime.value).toBe("");
      expect(c.formattedObservedAt.value).toBe("");
      expect(c.relativeObservedAt.value).toBe("");
      expect(c.relativeBootTime.value).toBe("");
      expect(c.serverLine.value).toBe("");
      expect(c.counts.value).toEqual([]);
      expect(c.healthCards.value).toEqual([]);
      expect(c.diagnosticsText()).toBe("");
      expect(c.hasChecks.value).toBe(false);
      expect(c.banner.value).toBeNull();
    });

    it("dates boot from now when the observed time can't be read", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      vi.setSystemTime(new Date("2026-09-01T08:00:00Z"));
      signInAs([]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        observedAt: "not a date",
      });
      const c = await mounted();

      expect(c.bootTime.value).toBe("2026-09-01T05:45:00.000Z");
    });

    it("counts one warning and nothing else", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        summary: {
          ...mockStatus.summary!,
          critical: 0,
          warnings: 1,
          tips: 0,
          passed: 0,
        },
        checks: [check("tokens.expiring", "warn", "1 token expires")],
      });
      const c = await mounted();

      expect(c.banner.value).toMatchObject({
        tone: "warn",
        title: "1 thing needs attention",
      });
      expect(c.banner.value?.detail).toMatch(/^1 warning\. Checked/);
    });

    it.each([
      { file: "missing" as const, title: "The master key file is missing" },
      {
        file: "unreadable" as const,
        title: "The master key file can't be read",
      },
    ])("names a key file that is $file", async ({ file, title }) => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...keyChanged,
        health: { ...keyChanged.health!, masterKey: { status: "crit", file } },
      });
      const c = await mounted();

      expect(c.banner.value?.title).toBe(title);
    });

    const health = mockStatus.health!;
    it.each([
      {
        state: "a database that doesn't answer",
        change: {
          database: { status: "crit" as const, pingMs: null, sizeBytes: null },
        },
        id: "database",
        card: {
          value: "Down",
          badge: { text: "down" },
          detail: "Not answering",
        },
      },
      {
        state: "a slow database",
        change: { database: { ...health.database, status: "warn" as const } },
        id: "database",
        card: { value: "Slow", badge: { text: "slow" } },
      },
      {
        state: "a broken audit log never checked",
        change: {
          auditLog: { ...health.auditLog, intact: false, checkedAt: null },
        },
        id: "auditLog",
        card: {
          value: "Broken",
          badge: { text: "broken" },
          detail: "Not checked yet",
        },
      },
      {
        state: "an audit log of unknown state",
        change: { auditLog: { ...health.auditLog, intact: null } },
        id: "auditLog",
        card: { value: "Unknown", badge: { text: "unknown" } },
      },
    ])("reads $state", async ({ change, id, card }) => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        health: { ...health, ...change },
      });
      const c = await mounted();

      expect(c.healthCards.value.find((item) => item.id === id)).toMatchObject(
        card,
      );
    });

    const activity = mockStatus.activity!;
    const activityTile = async (
      change: Partial<instanceApi.StatusResponse["activity"] & object>,
      id: string,
    ) => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        activity: { ...activity, ...change },
      });
      const c = await mounted();
      return c.activityTiles.value.find((item) => item.id === id);
    };

    it("says no one read a secret when the readers are all zero", async () => {
      const tile = await activityTile(
        {
          secretReads: { ...activity.secretReads, runnerTokens: 0, people: 0 },
        },
        "secretReads",
      );

      expect(tile?.detail).toBe("None in the last day");
    });

    it("warns when sign-in attempts were rate limited", async () => {
      const tile = await activityTile(
        { rateLimited: { total: 4, hourly: [] } },
        "rateLimited",
      );

      expect(tile).toMatchObject({
        tone: "warn",
        detail: "Sign-in attempts refused by the limits",
      });
    });

    it("lists every account that failed to sign in", async () => {
      const tile = await activityTile(
        {
          failedSignIns: {
            ...activity.failedSignIns,
            accounts: ["a@dopbase.com", "b@dopbase.com"],
            addresses: [],
          },
        },
        "failedSignIns",
      );

      expect(tile?.detail).toBe("For a@dopbase.com and b@dopbase.com");
    });

    it("describes sign-in failures the server sent with no account or address lists", async () => {
      signInAs(["instance.view"]);
      const activity = mockStatus.activity!;
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        activity: {
          ...activity,
          failedSignIns: {
            total: 2,
            hourly: [],
            accounts: null,
            addresses: null,
          },
        },
      });
      const c = await mounted();
      expect(
        c.activityTiles.value.find((item) => item.id === "failedSignIns")
          ?.detail,
      ).toBe("In the last day");
    });

    it.each([
      { name: "no fix path", fixPath: null, id: "x", fix: null },
      {
        name: "the audit log without audit.read",
        fixPath: "/audit",
        id: "audit.chain",
        fix: null,
      },
      {
        name: "users without users.manage",
        fixPath: "/users",
        id: "users.x",
        fix: null,
      },
      {
        name: "a page that needs no capability",
        fixPath: "/settings",
        id: "other",
        fix: {
          label: "Open",
          icon: "external",
          kind: "route",
          to: "/settings",
        },
      },
      {
        name: "release notes",
        fixPath: "https://example.test/release",
        id: "version.latest",
        fix: {
          label: "Release notes",
          icon: "external",
          kind: "external",
          to: "https://example.test/release",
        },
      },
    ])("picks the fix for $name", async ({ fixPath, id, fix }) => {
      signInAs(["instance.view"]);
      const c = await mounted();

      expect(c.fixAction(check(id, "warn", "Check", { fixPath }))).toEqual(fix);
    });

    it("opens an external fix in a new tab", async () => {
      signInAs(["instance.view"]);
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      onTestFinished(() => open.mockRestore());
      const c = await mounted();

      await c.runFix(
        check("version.latest", "tip", "New release", {
          fixPath: "https://example.test/release",
        }),
      );

      expect(open).toHaveBeenCalledExactlyOnceWith(
        "https://example.test/release",
        "_blank",
        "noopener",
      );
    });

    it("explains other run failures", async () => {
      signInAs(["instance.view"]);
      vi.mocked(instanceApi.runStatusChecks).mockRejectedValueOnce(
        new Error("Server busy."),
      );
      const c = await mounted();

      await c.runChecks();

      expect(c.runError.value).toBe("Server busy.");
    });

    it("writes a short report without checks or activity", async () => {
      signInAs([]);
      vi.mocked(instanceApi.fetchStatus).mockResolvedValue({
        ...mockStatus,
        summary: null,
        checks: null,
        activity: null,
        latestRelease: null,
        health: null,
      });
      const c = await mounted();

      expect(c.diagnosticsText()).toBe(
        "Vault 0.1.0 on linux/x86_64, up 2h 15m\nObserved 2026-08-28T12:00:00Z",
      );
    });

    it("says nothing when the key download is cancelled", async () => {
      signInAs([], { adminId: "usr_root", role: "root" });
      vi.mocked(backupsApi.downloadMasterKeyBlob).mockRejectedValueOnce(
        new DOMException("cancelled", "AbortError"),
      );
      const c = await mounted();

      await c.downloadMasterKey();

      expect(c.masterKeyMessage.value).toBeNull();
    });
  });
});
