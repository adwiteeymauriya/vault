import { apiRequest } from "./http.client";
import type { Level } from "./access.api";

const base = "/api/v1/secret-shares";

export type ShareSource =
  | { kind: "text"; title: string; value: string }
  | { kind: "saved"; collectionId: string; key: string };

export interface PublicShare {
  id: string;
  title: string;
  expiresAt: number;
  views: number;
  remaining: number;
}

export interface ShareSettings {
  enabled: boolean;
  maxMinutes: number;
  maxViews: number;
  shares: PublicShare[];
}

export async function getShares(): Promise<ShareSettings> {
  return (await apiRequest<ShareSettings>(base)).data;
}

export async function createShare(
  body: { source: ShareSource; expiresAt: string; views: number },
  signal?: AbortSignal,
): Promise<{ url: string; share: PublicShare }> {
  return (
    await apiRequest<{ url: string; share: PublicShare }>(base, {
      method: "POST",
      body,
      signal,
    })
  ).data;
}

export async function revokeShare(id: string): Promise<void> {
  await apiRequest(`${base}/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface ShareFolder {
  id: string;
  path: string;
  level?: Level;
}

export async function shareFolders(
  id: string,
  signal: AbortSignal,
): Promise<ShareFolder[]> {
  return (
    await apiRequest<ShareFolder[]>(
      `/api/v1/environments/${encodeURIComponent(id)}/folders`,
      { signal },
    )
  ).data;
}
