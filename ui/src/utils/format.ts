import type { AccountRole } from "~/services/auth.api";
import type { Level } from "~/services/access.api";

/** Formats an RFC 3339 timestamp as a compact relative age, e.g. `2h ago`. */
export function formatRelativeTime(
  iso: string,
  now: Date = new Date(),
): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const seconds = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

/**
 * Formats an RFC 3339 timestamp as a one-unit age for tight columns: `now`
 * under a minute, then `5m`, `4h`, `3d` or `2y`. There is no month unit, so
 * anything under a year counts days. Show the full date beside it, as a
 * title or tooltip.
 */
export function formatAge(iso: string, now: Date = new Date()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const seconds = Math.max(0, Math.floor((now.getTime() - then) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 365) return `${days}d`;
  return `${Math.floor(days / 365)}y`;
}

/** Formats an RFC 3339 timestamp in the browser locale, e.g. audit details. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Formats an RFC 3339 timestamp as a date in the browser locale, e.g. `Jan 25, 2027`. */
export function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

/** Zero-pads seconds for the reveal countdown, e.g. `28s`. */
export function formatCountdown(seconds: number): string {
  return `${seconds}s`;
}

export function formatDays(days: number): string {
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** Formats seconds into a human-readable duration, e.g. `2h 15m`, `45s`, `3d 4h`. */
export function formatDuration(seconds: number): string {
  if (seconds <= 0 || Number.isNaN(seconds)) return "0s";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  return `${s}s`;
}

/**
 * Formats byte counts into human-readable strings, e.g. `128 KB`, `1.4 MB`.
 * `roundUp` is for a size shown next to a limit: rounded to the nearest
 * unit, a file just over 64 KB would read as 64 KB.
 */
export function formatBytes(
  bytes: number,
  { roundUp = false }: { roundUp?: boolean } = {},
): string {
  if (bytes <= 0 || Number.isNaN(bytes)) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  const round = roundUp ? Math.ceil : Math.round;
  // One decimal below 10, whole units from 10 up.
  const shown = (val: number) => {
    const tenths = round(val * 10) / 10;
    return tenths >= 10 ? round(val) : tenths;
  };
  let unitIndex = 0;
  let val = bytes / 1024;
  // Rounding can carry 1023.6 KB up to 1024 KB, which is 1.0 MB.
  while (shown(val) >= 1024 && unitIndex < units.length - 1) {
    val /= 1024;
    unitIndex++;
  }
  const amount = shown(val);
  return `${amount >= 10 ? amount : amount.toFixed(1)} ${units[unitIndex]}`;
}

// Labels for the legacy role names. Prefer the role's own name, which the
// server sends as `roleName`; these cover responses without one.
const ROLE_LABELS: Record<AccountRole, string> = {
  root: "Root Administrator",
  admin: "Administrator",
  member: "Member",
  ai_agent: "AI Agent",
};

/** The name of an account role as people see it, e.g. `Root Administrator`. */
export function formatRole(role: string): string {
  return ROLE_LABELS[role as AccountRole] ?? role;
}

const LEVEL_LABELS: Record<Level, string> = {
  none: "No access",
  metadata: "Names only",
  read: "Read",
  write: "Write",
  manage: "Manage",
  project_manager: "Project manager",
};

/** An access level as people see it, e.g. `Names only`. */
export function formatLevel(level: Level): string {
  return LEVEL_LABELS[level];
}

/** "staging", "staging and prod", "staging, prod and qa". */
export function formatList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Names how this server is run for auth page footers: `Secure cloud` on a
 * `*.dopbase.dev` workspace, `Self-hosted` anywhere else.
 */
export function formatHosting(hostname: string): string {
  return isCloudHost(hostname) ? "Secure cloud" : "Self-hosted";
}

/** Dopbase Cloud runs every workspace at `<name>.dopbase.dev`. */
export function isCloudHost(hostname: string): boolean {
  return hostname.toLowerCase().endsWith(".dopbase.dev");
}
