import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useEffect, useState } from "react";
import { viewerSettings, viewerSettingsRpc, type ViewerSettings } from "../shared/settings";

// The viewer reads its settings over the settings RPC rather than through the settings hook, so the
// reader, its file panel and the in-viewer panel all see the same values. One cache serves them, and
// the settings screen publishes a save through `publishViewerSettings`.
type ReadSettings = () => Promise<RpcOutput<typeof viewerSettingsRpc.read>>;
type WriteSettings = (input: RpcInput<typeof viewerSettingsRpc.write>) => Promise<RpcOutput<typeof viewerSettingsRpc.write>>;

const defaults = (): ViewerSettings => viewerSettings.schema.parse({});
const REREAD_MS = 5_000;

let current = defaults();
let readAt = 0;
let reading: Promise<void> | null = null;
let saves = 0;
const listeners = new Set<(values: ViewerSettings) => void>();

export const viewerPreferences = { get: (): ViewerSettings => current };

function parse(values: unknown): ViewerSettings {
  const parsed = viewerSettings.schema.safeParse(values);
  return parsed.success ? parsed.data : defaults();
}

function publish(values: ViewerSettings) {
  current = values;
  for (const listener of listeners) listener(values);
}

export function subscribeViewerPreferences(listener: (values: ViewerSettings) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Reads the values and returns the revision a write must quote. Throws for a host that answered with
// values it could not store.
export async function readViewerSettings(read: ReadSettings): Promise<{ values: ViewerSettings; revision: string }> {
  const answer = await read();
  if (answer.status !== "ready") {
    throw new Error(answer.status === "invalid" ? answer.error : "Settings could not be read");
  }
  const values = parse(answer.values);
  publish(values);
  readAt = Date.now();
  return { values, revision: answer.revision };
}

// Reads at most once per REREAD_MS, and never twice at once: every surface that shows a viewer uses it.
export function refreshViewerSettings(read: ReadSettings): Promise<void> {
  if (reading) return reading;
  if (Date.now() - readAt < REREAD_MS) return Promise.resolve();
  const savesBefore = saves;
  reading = readViewerSettings(read)
    .then(() => {
      // A read that started before a save answers with the values from before it.
      if (saves !== savesBefore) return;
    }, () => {})
    .finally(() => {
      readAt = Date.now();
      reading = null;
    });
  return reading;
}

// A save is a read-modify-write so one setting never drops what another client changed meanwhile.
// Answers false when the host kept the values of a newer save; the caller may show that and retry.
export async function saveViewerSettings(read: ReadSettings, write: WriteSettings, patch: Partial<ViewerSettings>): Promise<boolean> {
  try {
    const { values, revision } = await readViewerSettings(read);
    const answer = await write({ revision, values: { ...values, ...patch } });
    if (answer.status !== "saved") return false;
    saves++;
    publish(parse(answer.values));
    return true;
  } catch {
    return false;
  }
}

// Called once when the plugin loads, so the first reader already knows the layout and whether
// positions are kept, instead of reading them after it has opened.
export function primeViewerPreferences(read: ReadSettings): void {
  void readViewerSettings(read).catch(() => {});
}

// Surfaces that save through the host's settings hook publish the values here, so an open reader
// takes the change without a reload.
export function rememberViewerSettings(patch: Partial<ViewerSettings>): void {
  publish({ ...current, ...patch });
}

export function useViewerPreferences(): ViewerSettings {
  const readRpc = useRpc(viewerSettingsRpc.read);
  const read = useCallback(() => readRpc({}), [readRpc]);
  const [values, setValues] = useState<ViewerSettings>(current);
  useEffect(() => subscribeViewerPreferences(setValues), []);
  useEffect(() => {
    void refreshViewerSettings(read);
  }, [read]);
  return values;
}
