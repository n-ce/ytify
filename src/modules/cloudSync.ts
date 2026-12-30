import { store, setStore, t } from "@stores";
import {
  CACHED_COLLECTION,
  getCollection,
  getCollectionsKeys,
  getLibraryAlbums,
  getLists,
  getReferencedTrackIds,
  getTracksMap,
  rehydrateStores,
} from "@modules/library";
import { deleteTracks, getAllTracks, putTracks } from "@modules/trackStore";
import { lsGet, lsGetJSON, lsRemove, lsSet, lsSetJSON, unique } from "@utils";

// --- Protocol Types (matches src/backend/UserSyncDO.ts) ---

export type ListKey = "channels" | "playlists" | "albums";

export type CollectionOp =
  | { kind: "patch"; upsert?: string[]; remove?: string[]; prepend?: boolean }
  | { kind: "replace"; ids: string[] }
  | { kind: "delete" };

export interface SyncListItem {
  id: string;
  name: string;
  img: string;
  author?: string;
  year?: string;
  type?: string;
}

export interface ListOp {
  upsert?: SyncListItem[];
  removeIds?: string[];
  replace?: SyncListItem[];
}

export interface SyncOps {
  collections?: Record<string, CollectionOp>;
  lists?: Partial<Record<ListKey, ListOp>>;
  tracks?: Record<string, TrackItem>;
}

interface SyncResponse {
  rev: number;
  changed: boolean;
  empty?: boolean;
  reset?: boolean;
  collections?: Record<string, string[]>;
  lists?: Partial<Record<ListKey, SyncListItem[]>>;
  tracks?: Record<string, TrackItem>;
  deletedCollections?: string[];
}

// --- Storage Keys & Scheduling Constants ---

const ACCOUNT_KEY = "dbsync_account";
const REV_KEY = "dbsync_rev";
const LAST_SYNC_KEY = "dbsync_last_sync";
const COOLDOWN_KEY = "dbsync_cooldown_until";
const OPS_KEY = "dbsync_ops";

const LEGACY_KEYS = [
  "dbsync_dirty_tracks",
  "dbsync_dirty_collections",
  "dbsync_confirmed_tracks",
];

const LIST_KEYS: readonly ListKey[] = ["channels", "playlists", "albums"];
const PREPEND_COLLECTIONS = new Set(["history", "favorites", "liked"]);
const MAX_HISTORY_SIZE = 1000;
const PASSIVE_COOLDOWN_MS = 10 * 60 * 1000;
const DIRTY_VISIBLE_COOLDOWN_MS = 30 * 1000;
const SYNC_DEBOUNCE_MS = 45 * 1000;
const HISTORY_DEBOUNCE_MS = 3 * 60 * 1000;
const MAX_WAIT_MS = 3 * 60 * 1000;
const QUOTA_COOLDOWN_MS = 15 * 60 * 1000;
const KEEPALIVE_MAX_BYTES = 60_000;
const MAX_RETRIES = 3;

const sanitizeTrack = (track: TrackItem): TrackItem => {
  const clean: TrackItem = {
    id: track.id,
    title: track.title,
    duration: track.duration || "",
    author: track.author || "",
    authorId: track.authorId || "",
  };
  if (typeof track.modified === "number" && Number.isFinite(track.modified)) {
    clean.modified = track.modified;
  }
  if (track.img) clean.img = track.img;
  if (track.albumId) clean.albumId = track.albumId;
  if (track.albumTitle) clean.albumTitle = track.albumTitle;
  return clean;
};

const getRev = () => Math.max(0, Number(lsGet(REV_KEY)) || 0);
const setRev = (rev: number) => lsSet(REV_KEY, String(Math.max(0, rev)));

const getLastSyncTime = () => Math.max(0, Number(lsGet(LAST_SYNC_KEY)) || 0);
const setLastSyncTime = (ts: number) => lsSet(LAST_SYNC_KEY, String(ts));

const getCooldownUntil = () => Math.max(0, Number(lsGet(COOLDOWN_KEY)) || 0);
const setCooldownUntil = (ts: number) => {
  if (ts > 0) lsSet(COOLDOWN_KEY, String(ts));
  else lsRemove(COOLDOWN_KEY);
};

const isDeviceLocal = (name: string) => name === CACHED_COLLECTION;

// --- Pending Ops Persistence & Coalescing ---

function loadOps(): SyncOps {
  const raw = lsGetJSON<SyncOps | null>(OPS_KEY, null);
  return raw && typeof raw === "object" ? raw : {};
}

function saveOps(ops: SyncOps): void {
  if (hasOps(ops)) lsSetJSON(OPS_KEY, ops);
  else lsRemove(OPS_KEY);
}

export function hasOps(ops: SyncOps = loadOps()): boolean {
  if (ops.collections && Object.keys(ops.collections).length > 0) return true;
  if (ops.tracks && Object.keys(ops.tracks).length > 0) return true;
  if (ops.lists) {
    for (const k of LIST_KEYS) {
      const op = ops.lists[k];
      if (
        op &&
        (Array.isArray(op.replace) ||
          (op.upsert && op.upsert.length > 0) ||
          (op.removeIds && op.removeIds.length > 0))
      ) {
        return true;
      }
    }
  }
  return false;
}

function isHistoryOnlyOps(ops: SyncOps): boolean {
  if (ops.lists) {
    for (const k of LIST_KEYS) {
      if (ops.lists[k]) return false;
    }
  }
  const colNames = ops.collections ? Object.keys(ops.collections) : [];
  if (colNames.length === 0) return false;
  if (colNames.some((n) => n !== "history")) return false;
  if (ops.tracks) {
    const historyOp = ops.collections?.history;
    const historyIds = new Set(
      historyOp?.kind === "patch"
        ? historyOp.upsert || []
        : historyOp?.kind === "replace"
          ? historyOp.ids
          : [],
    );
    for (const id of Object.keys(ops.tracks)) {
      if (!historyIds.has(id)) return false;
    }
  }
  return true;
}

function mergeCollectionOp(
  prev: CollectionOp | undefined,
  next: CollectionOp,
  name: string,
): CollectionOp {
  const limit = name === "history" ? MAX_HISTORY_SIZE : undefined;

  if (next.kind === "delete" || next.kind === "replace") {
    return next.kind === "replace"
      ? {
          kind: "replace",
          ids: limit ? next.ids.slice(0, limit) : [...next.ids],
        }
      : { kind: "delete" };
  }

  if (prev?.kind === "replace") {
    const removeSet = new Set(next.remove || []);
    const upsertIds = unique(next.upsert || []);
    const upsertSet = new Set(upsertIds);
    const base = prev.ids.filter(
      (id) => !removeSet.has(id) && !upsertSet.has(id),
    );
    const prepend = next.prepend ?? PREPEND_COLLECTIONS.has(name);
    const combined = prepend
      ? [...upsertIds, ...base]
      : [...base, ...upsertIds];
    return {
      kind: "replace",
      ids: limit ? combined.slice(0, limit) : combined,
    };
  }

  if (prev?.kind === "delete") {
    const ids = unique(next.upsert || []);
    return { kind: "replace", ids: limit ? ids.slice(0, limit) : ids };
  }

  const upsertSet = new Set(prev?.upsert || []);
  const removeSet = new Set(prev?.remove || []);
  for (const id of next.remove || []) {
    if (!id) continue;
    upsertSet.delete(id);
    removeSet.add(id);
  }
  for (const id of next.upsert || []) {
    if (!id) continue;
    removeSet.delete(id);
    // Keep newest order for prepended collections
    upsertSet.delete(id);
    if (next.prepend ?? PREPEND_COLLECTIONS.has(name)) {
      const reordered = [id, ...upsertSet];
      upsertSet.clear();
      for (const r of reordered) upsertSet.add(r);
    } else {
      upsertSet.add(id);
    }
  }
  const merged: CollectionOp = {
    kind: "patch",
    prepend: next.prepend ?? prev?.prepend ?? PREPEND_COLLECTIONS.has(name),
  };
  if (upsertSet.size > 0) merged.upsert = Array.from(upsertSet);
  if (removeSet.size > 0) merged.remove = Array.from(removeSet);
  return merged;
}

function mergeListOp(prev: ListOp | undefined, next: ListOp): ListOp {
  if (Array.isArray(next.replace)) {
    return { replace: [...next.replace] };
  }
  if (prev && Array.isArray(prev.replace)) {
    const removeSet = new Set(next.removeIds || []);
    const map = new Map<string, SyncListItem>();
    for (const item of prev.replace) {
      if (item?.id && !removeSet.has(item.id)) map.set(item.id, item);
    }
    for (const item of next.upsert || []) {
      if (item?.id) map.set(item.id, item);
    }
    return { replace: Array.from(map.values()) };
  }

  const removeSet = new Set(prev?.removeIds || []);
  const upsertMap = new Map<string, SyncListItem>();
  for (const item of prev?.upsert || []) {
    if (item?.id) upsertMap.set(item.id, item);
  }
  for (const id of next.removeIds || []) {
    upsertMap.delete(id);
    removeSet.add(id);
  }
  for (const item of next.upsert || []) {
    if (!item?.id) continue;
    removeSet.delete(item.id);
    upsertMap.set(item.id, item);
  }
  const merged: ListOp = {};
  if (upsertMap.size > 0) merged.upsert = Array.from(upsertMap.values());
  if (removeSet.size > 0) merged.removeIds = Array.from(removeSet);
  return merged;
}

function subtractAckedOps(sent: SyncOps): void {
  const cur = loadOps();
  if (sent.collections && cur.collections) {
    for (const [name, sentOp] of Object.entries(sent.collections)) {
      const curOp = cur.collections[name];
      if (!curOp) continue;
      if (sentOp.kind === "delete" && curOp.kind === "delete") {
        delete cur.collections[name];
      } else if (
        sentOp.kind === "replace" &&
        curOp.kind === "replace" &&
        JSON.stringify(sentOp.ids) === JSON.stringify(curOp.ids)
      ) {
        delete cur.collections[name];
      } else if (sentOp.kind === "patch" && curOp.kind === "patch") {
        const sentUp = new Set(sentOp.upsert || []);
        const sentRm = new Set(sentOp.remove || []);
        const remUp = (curOp.upsert || []).filter((id) => !sentUp.has(id));
        const remRm = (curOp.remove || []).filter((id) => !sentRm.has(id));
        if (remUp.length === 0 && remRm.length === 0) {
          delete cur.collections[name];
        } else {
          cur.collections[name] = {
            kind: "patch",
            prepend: curOp.prepend,
            ...(remUp.length ? { upsert: remUp } : {}),
            ...(remRm.length ? { remove: remRm } : {}),
          };
        }
      }
    }
    if (Object.keys(cur.collections).length === 0) delete cur.collections;
  }

  if (sent.lists && cur.lists) {
    for (const k of LIST_KEYS) {
      const sentOp = sent.lists[k];
      const curOp = cur.lists[k];
      if (!sentOp || !curOp) continue;
      if (
        Array.isArray(sentOp.replace) &&
        Array.isArray(curOp.replace) &&
        JSON.stringify(sentOp.replace) === JSON.stringify(curOp.replace)
      ) {
        delete cur.lists[k];
      } else if (
        !Array.isArray(sentOp.replace) &&
        !Array.isArray(curOp.replace)
      ) {
        const sentUp = new Map(
          (sentOp.upsert || []).map((i) => [i.id, JSON.stringify(i)]),
        );
        const sentRm = new Set(sentOp.removeIds || []);
        const remUp = (curOp.upsert || []).filter(
          (i) => sentUp.get(i.id) !== JSON.stringify(i),
        );
        const remRm = (curOp.removeIds || []).filter((id) => !sentRm.has(id));
        if (remUp.length === 0 && remRm.length === 0) {
          delete cur.lists[k];
        } else {
          cur.lists[k] = {
            ...(remUp.length ? { upsert: remUp } : {}),
            ...(remRm.length ? { removeIds: remRm } : {}),
          };
        }
      }
    }
    if (Object.keys(cur.lists).length === 0) delete cur.lists;
  }

  if (sent.tracks && cur.tracks) {
    for (const [id, sentTrack] of Object.entries(sent.tracks)) {
      const curTrack = cur.tracks[id];
      if (curTrack && JSON.stringify(curTrack) === JSON.stringify(sentTrack)) {
        delete cur.tracks[id];
      }
    }
    if (Object.keys(cur.tracks).length === 0) delete cur.tracks;
  }

  saveOps(cur);
}

/** Records a collection mutation (add/remove/replace/delete/rename). */
export function recordCollectionOp(
  name: string,
  op: CollectionOp,
  tracks?: TrackItem[],
): void {
  if (!name || isDeviceLocal(name) || !store.config.dbsync) return;
  const ops = loadOps();
  ops.collections ||= {};
  ops.collections[name] = mergeCollectionOp(ops.collections[name], op, name);

  if (tracks?.length) {
    ops.tracks ||= {};
    for (const track of tracks) {
      if (track?.id && track.title) {
        ops.tracks[track.id] = sanitizeTrack(track);
      }
    }
  }

  saveOps(ops);
  scheduleSync();
}

/** Records a collection rename as atomic delete(old) + replace(new). */
export function recordCollectionRename(
  oldName: string,
  newName: string,
  ids: string[],
): void {
  if (!store.config.dbsync) return;
  const ops = loadOps();
  ops.collections ||= {};
  if (oldName && !isDeviceLocal(oldName)) {
    ops.collections[oldName] = { kind: "delete" };
  }
  if (newName && !isDeviceLocal(newName)) {
    ops.collections[newName] = { kind: "replace", ids: [...ids] };
  }
  saveOps(ops);
  scheduleSync();
}

/** Records a list mutation (`channels`, `playlists`, or `albums`). */
export function recordListOp(key: ListKey, op: ListOp): void {
  if (!store.config.dbsync) return;
  const ops = loadOps();
  ops.lists ||= {};
  ops.lists[key] = mergeListOp(ops.lists[key], op);
  saveOps(ops);
  scheduleSync();
}

/** Records metadata repairs/updates for existing tracks. */
export function recordTrackUpdates(tracks: TrackItem[]): void {
  if (!store.config.dbsync || !tracks.length) return;
  const ops = loadOps();
  ops.tracks ||= {};
  for (const track of tracks) {
    if (track?.id && track.title) {
      ops.tracks[track.id] = sanitizeTrack(track);
    }
  }
  saveOps(ops);
  scheduleSync();
}

// --- Full Library Snapshot Builder (Initial Sync Only) ---

function buildFullLocalOps(): SyncOps {
  const collections: Record<string, CollectionOp> = {};
  const referenced = new Set<string>();

  for (const name of getCollectionsKeys()) {
    if (isDeviceLocal(name)) continue;
    const ids = getCollection(name);
    collections[name] = {
      kind: "replace",
      ids: name === "history" ? ids.slice(0, MAX_HISTORY_SIZE) : ids,
    };
    for (const id of ids) referenced.add(id);
  }

  const lists: Partial<Record<ListKey, ListOp>> = {};
  const channels = getLists("channels");
  const playlists = getLists("playlists");
  const albums = getLibraryAlbums();
  if (channels.length) lists.channels = { replace: channels };
  if (playlists.length) lists.playlists = { replace: playlists };
  if (albums.length) lists.albums = { replace: albums };

  // Strictly upload only tracks referenced by synced collections (excludes cached-only tracks per REQ-CS-011).
  const allTracks = getAllTracks();
  const tracks: Record<string, TrackItem> = {};
  for (const id of referenced) {
    const tItem = allTracks[id];
    if (tItem?.title) tracks[id] = sanitizeTrack(tItem);
  }

  return {
    ...(Object.keys(collections).length ? { collections } : {}),
    ...(Object.keys(lists).length ? { lists } : {}),
    ...(Object.keys(tracks).length ? { tracks } : {}),
  };
}

// --- Merging Server Updates into Local State ---

function mergeItemList<T extends { id: string }>(local: T[], server: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of server) {
    if (item?.id) map.set(item.id, item);
  }
  for (const item of local) {
    if (item?.id) {
      const prev = map.get(item.id);
      map.set(item.id, prev ? { ...prev, ...item } : item);
    }
  }
  return Array.from(map.values());
}

async function applyServerUpdates(
  data: SyncResponse,
  isInitialUnion: boolean,
): Promise<SyncOps | null> {
  const followUp: SyncOps = {};
  const localTracks = getTracksMap();
  const tracksToPut: TrackItem[] = [];

  if (data.tracks) {
    for (const [id, track] of Object.entries(data.tracks)) {
      if (track?.title) {
        const clean = sanitizeTrack({ ...track, id });
        const local = localTracks[id];
        // Preserve device-local play frequency stats across remote metadata updates.
        if (local?.playCount) clean.playCount = local.playCount;
        if (local?.lastPlayed) clean.lastPlayed = local.lastPlayed;
        tracksToPut.push(clean);
      }
    }
  }
  if (tracksToPut.length > 0) {
    await putTracks(tracksToPut);
  }

  // Collections
  if (data.collections) {
    for (const [name, remoteIds] of Object.entries(data.collections)) {
      if (!name || isDeviceLocal(name) || !Array.isArray(remoteIds)) continue;
      if (isInitialUnion) {
        const localIds = getCollection(name);
        if (localIds.length > 0) {
          const isPrepend = PREPEND_COLLECTIONS.has(name);
          const mergedRaw = isPrepend
            ? unique([...localIds, ...remoteIds])
            : unique([...remoteIds, ...localIds]);
          const merged =
            name === "history"
              ? mergedRaw.slice(0, MAX_HISTORY_SIZE)
              : mergedRaw;
          lsSetJSON(`library_${name}`, merged);

          const remoteSet = new Set(remoteIds);
          const localExtras = localIds.filter((id) => !remoteSet.has(id));
          if (localExtras.length > 0) {
            (followUp.collections ||= {})[name] = {
              kind: "patch",
              upsert: localExtras,
              prepend: isPrepend,
            };
            for (const id of localExtras) {
              if (localTracks[id]?.title) {
                (followUp.tracks ||= {})[id] = sanitizeTrack(localTracks[id]);
              }
            }
          }
          continue;
        }
      }
      lsSetJSON(`library_${name}`, remoteIds);
    }
  }

  // On initial union, also push any local-only collections absent from server.
  if (isInitialUnion) {
    const remoteCollections = data.collections || {};
    for (const name of getCollectionsKeys()) {
      if (isDeviceLocal(name) || name in remoteCollections) continue;
      const localIds = getCollection(name);
      if (localIds.length === 0) continue;
      (followUp.collections ||= {})[name] = {
        kind: "replace",
        ids:
          name === "history" ? localIds.slice(0, MAX_HISTORY_SIZE) : localIds,
      };
      for (const id of localIds) {
        if (localTracks[id]?.title) {
          (followUp.tracks ||= {})[id] = sanitizeTrack(localTracks[id]);
        }
      }
    }
  }

  // Lists (channels, playlists, albums)
  if (data.lists) {
    for (const listKey of LIST_KEYS) {
      const remoteItems = data.lists[listKey];
      if (!Array.isArray(remoteItems)) continue;
      if (isInitialUnion) {
        const localItems =
          listKey === "albums" ? getLibraryAlbums() : getLists(listKey);
        if (localItems.length > 0) {
          const merged = mergeItemList<SyncListItem>(
            localItems as SyncListItem[],
            remoteItems,
          );
          lsSetJSON(`library_${listKey}`, merged);
          const remoteSet = new Set(remoteItems.map((i) => i.id));
          const extras = (localItems as SyncListItem[]).filter(
            (i) => i?.id && !remoteSet.has(i.id),
          );
          if (extras.length > 0) {
            (followUp.lists ||= {})[listKey] = { upsert: extras };
          }
          continue;
        }
      }
      lsSetJSON(`library_${listKey}`, remoteItems);
    }
  }

  // Deleted collections (never touches `library_cached`)
  if (data.deletedCollections?.length && !isInitialUnion) {
    for (const name of data.deletedCollections) {
      if (!name || isDeviceLocal(name)) continue;
      lsRemove(`library_${name}`);
    }
  }

  // Local orphan GC — exempts every track in `library_cached` (REQ-CS-011).
  if (data.collections || data.deletedCollections?.length) {
    const referenced = getReferencedTrackIds();
    const toDelete: string[] = [];
    const currentTracks = getAllTracks();
    for (const id of Object.keys(currentTracks)) {
      if (!referenced.has(id)) toDelete.push(id);
    }
    if (toDelete.length > 0) await deleteTracks(toDelete);
  }

  return hasOps(followUp) ? followUp : null;
}

// --- Network Request & Scheduling State Machine ---

let isSyncing = false;
let syncQueued = false;
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let firstDirtyAt = 0;

function clearPendingTimer(): void {
  if (syncTimer) {
    clearTimeout(syncTimer);
    syncTimer = null;
  }
}

async function postSync(
  userId: string,
  sinceRev: number,
  ops?: SyncOps,
  keepalive = false,
): Promise<Response> {
  const body = JSON.stringify(ops ? { sinceRev, ops } : { sinceRev });
  const init: RequestInit = {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${userId}`,
    },
    body,
  };
  if (keepalive && body.length <= KEEPALIVE_MAX_BYTES) {
    init.keepalive = true;
  }
  return fetch(`${store.api}/v2/sync`, init);
}

async function fetchSyncWithRetry(
  userId: string,
  sinceRev: number,
  ops: SyncOps | undefined,
  keepalive = false,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await postSync(userId, sinceRev, ops, keepalive);
    if (
      res.status !== 429 &&
      [502, 503, 504].includes(res.status) &&
      attempt < MAX_RETRIES
    ) {
      const base = 2000 * Math.pow(2, attempt);
      const jitter = Math.floor(Math.random() * 500);
      await new Promise((r) => setTimeout(r, base + jitter));
      continue;
    }
    return res;
  }
}

export async function runSync(
  userId: string,
  opts?: { force?: boolean; keepalive?: boolean },
): Promise<{ success: boolean; message: string }> {
  const force = Boolean(opts?.force);
  const now = Date.now();

  if (!force && getCooldownUntil() > now) {
    return {
      success: false,
      message: `${t("sync_failed")} 429 quota cooldown`,
    };
  }

  if (isSyncing) {
    syncQueued = true;
    return { success: true, message: "sync_queued" };
  }

  clearPendingTimer();
  isSyncing = true;
  firstDirtyAt = 0;
  setStore((s) => {
    s.syncState = "syncing";
  });

  try {
    const isAccountSwitchOrUpgrade =
      lsGet(ACCOUNT_KEY) !== userId || getRev() === 0;
    const sinceRev = isAccountSwitchOrUpgrade ? 0 : getRev();
    const sentOps = isAccountSwitchOrUpgrade ? undefined : loadOps();
    const sendingOps = sentOps && hasOps(sentOps) ? sentOps : undefined;

    const res = await fetchSyncWithRetry(
      userId,
      sinceRev,
      sendingOps,
      opts?.keepalive,
    );

    if (res.status === 429) {
      setCooldownUntil(Date.now() + QUOTA_COOLDOWN_MS);
      setStore((s) => {
        s.syncState = "error";
      });
      return { success: false, message: `${t("sync_failed")} HTTP 429 quota` };
    }

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }

    setCooldownUntil(0);
    const data = (await res.json()) as SyncResponse;
    let pushedChanges = Boolean(sendingOps);

    if (sendingOps) {
      subtractAckedOps(sendingOps);
    }

    if (data.empty && isAccountSwitchOrUpgrade) {
      // Server DO has no data yet — push full local library once.
      const initialOps = buildFullLocalOps();
      if (hasOps(initialOps)) {
        const pushRes = await fetchSyncWithRetry(
          userId,
          0,
          initialOps,
          opts?.keepalive,
        );
        if (pushRes.status === 429) {
          setCooldownUntil(Date.now() + QUOTA_COOLDOWN_MS);
          setStore((s) => {
            s.syncState = "error";
          });
          return {
            success: false,
            message: `${t("sync_failed")} HTTP 429 quota`,
          };
        }
        if (!pushRes.ok) {
          throw new Error(`Initial push failed: HTTP ${pushRes.status}`);
        }
        const pushData = (await pushRes.json()) as SyncResponse;
        setRev(pushData.rev);
        pushedChanges = true;
      } else {
        setRev(0);
      }
      lsSet(ACCOUNT_KEY, userId);
      LEGACY_KEYS.forEach(lsRemove);
      setLastSyncTime(Date.now());
      setStore((s) => {
        s.syncState = "synced";
      });
      return { success: true, message: t("sync_initial_complete") };
    }

    if (data.changed) {
      const followUp = await applyServerUpdates(
        data,
        isAccountSwitchOrUpgrade || Boolean(data.reset),
      );
      rehydrateStores();

      if (followUp && hasOps(followUp)) {
        const followRes = await fetchSyncWithRetry(userId, data.rev, followUp);
        if (followRes.ok) {
          const followData = (await followRes.json()) as SyncResponse;
          setRev(followData.rev);
          pushedChanges = true;
        } else {
          // Persist follow-up diff so it retries on next sync.
          const merged = loadOps();
          for (const [col, op] of Object.entries(followUp.collections || {})) {
            merged.collections ||= {};
            merged.collections[col] = mergeCollectionOp(
              merged.collections[col],
              op,
              col,
            );
          }
          for (const [lk, op] of Object.entries(followUp.lists || {})) {
            if (!op) continue;
            const k = lk as ListKey;
            merged.lists ||= {};
            merged.lists[k] = mergeListOp(merged.lists[k], op);
          }
          if (followUp.tracks) {
            merged.tracks = { ...followUp.tracks, ...merged.tracks };
          }
          saveOps(merged);
          setRev(data.rev);
        }
      } else {
        setRev(data.rev);
      }
    } else {
      setRev(data.rev);
    }

    lsSet(ACCOUNT_KEY, userId);
    LEGACY_KEYS.forEach(lsRemove);
    setLastSyncTime(Date.now());

    const stillDirty = hasOps();
    setStore((s) => {
      s.syncState = stillDirty ? "dirty" : "synced";
    });

    if (isAccountSwitchOrUpgrade) {
      return { success: true, message: t("sync_initial_complete") };
    }
    return {
      success: true,
      message:
        pushedChanges || data.changed
          ? t("sync_changes_synced")
          : t("sync_up_to_date"),
    };
  } catch (error) {
    console.error("[cloudSync] Sync failure:", error);
    const message = error instanceof Error ? error.message : String(error);
    setStore((s) => {
      s.syncState = "error";
    });
    return { success: false, message: `${t("sync_failed")} ${message}` };
  } finally {
    isSyncing = false;
    // Only re-schedule if genuinely new ops arrived during flight.
    if (syncQueued && store.config.dbsync) {
      syncQueued = false;
      if (hasOps()) scheduleSync();
    }
  }
}

export function scheduleSync(): void {
  if (!store.config.dbsync) return;
  const ops = loadOps();
  if (!hasOps(ops)) return;

  const now = Date.now();
  if (!firstDirtyAt) firstDirtyAt = now;

  const desiredDelay = isHistoryOnlyOps(ops)
    ? HISTORY_DEBOUNCE_MS
    : SYNC_DEBOUNCE_MS;
  const remainingMaxWait = Math.max(0, MAX_WAIT_MS - (now - firstDirtyAt));
  const delay = Math.min(desiredDelay, remainingMaxWait);

  clearPendingTimer();
  syncTimer = setTimeout(() => {
    syncTimer = null;
    if (store.config.dbsync) void runSync(store.config.dbsync);
  }, delay);
}

/** Runs on app boot only when pending ops exist or passive cooldown elapsed. */
export function maybeBootSync(): void {
  const userId = store.config.dbsync;
  if (!userId) return;

  const dirty = hasOps();
  const age = Date.now() - getLastSyncTime();
  if (!dirty && age < PASSIVE_COOLDOWN_MS) {
    setStore((s) => {
      s.syncState = "synced";
    });
    return;
  }

  setStore((s) => {
    s.syncState = dirty ? "dirty" : "synced";
  });
  clearPendingTimer();
  syncTimer = setTimeout(() => {
    syncTimer = null;
    if (store.config.dbsync) void runSync(store.config.dbsync);
  }, 2000);
}

export function resetSyncCursor(): void {
  lsRemove(REV_KEY);
  lsRemove(LAST_SYNC_KEY);
  lsRemove(COOLDOWN_KEY);
  lsRemove(OPS_KEY);
  LEGACY_KEYS.forEach(lsRemove);
  clearPendingTimer();
  firstDirtyAt = 0;
}

export function cleanupSyncState(): void {
  lsRemove(ACCOUNT_KEY);
  resetSyncCursor();
}

// --- Lifecycle Sync Listeners (Visibility / Online / Pagehide) ---

let lifecycleInitialized = false;

export function initSyncLifecycle(): void {
  if (
    lifecycleInitialized ||
    typeof window === "undefined" ||
    typeof document === "undefined"
  ) {
    return;
  }
  lifecycleInitialized = true;

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !store.config.dbsync) return;
    const age = Date.now() - getLastSyncTime();
    const threshold = hasOps()
      ? DIRTY_VISIBLE_COOLDOWN_MS
      : PASSIVE_COOLDOWN_MS;
    if (age >= threshold) {
      void runSync(store.config.dbsync);
    }
  });

  window.addEventListener("online", () => {
    if (store.config.dbsync && hasOps()) {
      void runSync(store.config.dbsync);
    }
  });

  window.addEventListener("pagehide", () => {
    if (
      store.config.dbsync &&
      hasOps() &&
      navigator.onLine !== false &&
      getCooldownUntil() <= Date.now()
    ) {
      void runSync(store.config.dbsync, { keepalive: true });
    }
  });
}
