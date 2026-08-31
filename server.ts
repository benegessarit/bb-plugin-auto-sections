// bb-plugin-auto-sections — files task-keyed threads into sidebar sections.
//
// A thread titled "HOPS-5 · Pilot 4" gets filed into a section named "HOPS",
// creating the section on first use. Each thread is filed at most once (a kv
// marker remembers it), so dragging a thread out of a section afterwards
// sticks — the plugin never re-files it.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { runSweep, type SweepResult } from "./core";

const FILED_PREFIX = "filed:";

// Abort-aware sleep that removes its listener on the timer path — a plain
// { once: true } listener on the long-lived service signal would leak one
// closure per sweep.
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done);
  });
}

export default async function plugin(bb: BbPluginApi) {
  function sweep(): Promise<SweepResult> {
    return runSweep({
      listUnsectionedThreads: () =>
        bb.sdk.threads.list({ unsectioned: true, archived: false }),
      listSections: () => bb.sdk.threadSections.list(),
      createSection: (name) => bb.sdk.threadSections.create({ name }),
      setThreadSection: async (threadId, sectionId) => {
        await bb.sdk.threads.update({ threadId, sectionId });
      },
      listFiledThreadIds: async () => {
        const keys = await bb.storage.kv.list(FILED_PREFIX);
        return new Set(keys.map((key) => key.slice(FILED_PREFIX.length)));
      },
      markFiled: (threadId, info) =>
        bb.storage.kv.set(`${FILED_PREFIX}${threadId}`, {
          ...info,
          filedAt: Date.now(),
        }),
      log: (message) => bb.log.info(message),
    });
  }

  // Markers for threads deleted while the plugin was running are cleaned here;
  // ones deleted while it was NOT running are swept at service start below.
  bb.events.on("thread.deleted", ({ thread }) => {
    void bb.storage.kv
      .delete(`${FILED_PREFIX}${thread.id}`)
      .catch((error) => bb.log.warn(`marker cleanup failed: ${String(error)}`));
  });

  async function reconcileMarkers(): Promise<void> {
    const keys = await bb.storage.kv.list(FILED_PREFIX);
    if (keys.length === 0) return;
    const live = new Set(
      (await bb.sdk.threads.list({ includeHidden: true })).map((t) => t.id),
    );
    let dropped = 0;
    for (const key of keys) {
      if (live.has(key.slice(FILED_PREFIX.length))) continue;
      await bb.storage.kv.delete(key);
      dropped += 1;
    }
    if (dropped > 0) bb.log.info(`dropped ${dropped} orphaned filed markers`);
  }

  bb.background.service("auto-file", {
    async start(signal) {
      try {
        await reconcileMarkers();
      } catch (error) {
        bb.log.warn(`marker reconciliation failed: ${String(error)}`);
      }
      let wake: (() => void) | null = null;
      let pending = true; // reconcile existing threads on startup
      const unsubscribe = bb.sdk.subscribe({
        event: "thread:changed",
        callback: (event) => {
          // title-changed also covers section moves (the server lumps them),
          // so our own filing triggers one extra converging no-op sweep.
          // archived-changed catches a task-keyed thread being unarchived.
          const relevant = event.changes.some(
            (change) =>
              change === "thread-created" ||
              change === "title-changed" ||
              change === "archived-changed",
          );
          if (!relevant) return;
          pending = true;
          wake?.();
        },
      });
      signal.addEventListener("abort", () => wake?.(), { once: true });
      try {
        while (!signal.aborted) {
          if (pending) {
            pending = false;
            try {
              await sweep();
            } catch (error) {
              bb.log.error(`sweep failed: ${String(error)}`);
            }
            // Debounce bursts (spawn + rename arrive close together).
            await sleep(2_000, signal);
          } else {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
            wake = null;
          }
        }
      } finally {
        unsubscribe();
      }
    },
  });

  bb.cli.register({
    name: "auto-sections",
    summary: "Auto-file task-keyed threads into sidebar sections",
    commands: [
      {
        name: "sweep",
        summary: "File all unsectioned task-keyed threads now",
        usage: "bb auto-sections sweep",
      },
      {
        name: "forget",
        summary: "Clear filed markers so threads can be re-filed",
        usage: "bb auto-sections forget [thread-id|--all]",
      },
    ],
    async run(argv) {
      const [command, arg, ...extra] = argv;
      if (extra.length > 0) {
        return { exitCode: 1, stderr: `unexpected argument: ${extra[0]}` };
      }
      if (command === "sweep" && arg === undefined) {
        const result = await sweep();
        return {
          exitCode: 0,
          stdout: `filed ${result.filed}, skipped ${result.skipped} (already filed once)`,
        };
      }
      if (command === "forget") {
        if (arg === "--all") {
          const keys = await bb.storage.kv.list(FILED_PREFIX);
          for (const key of keys) await bb.storage.kv.delete(key);
          return { exitCode: 0, stdout: `cleared ${keys.length} filed markers` };
        }
        if (arg) {
          const key = `${FILED_PREFIX}${arg}`;
          const existed = (await bb.storage.kv.get(key)) !== undefined;
          await bb.storage.kv.delete(key);
          return {
            exitCode: 0,
            stdout: existed
              ? `cleared marker for ${arg}`
              : `no marker for ${arg} (nothing to clear)`,
          };
        }
        return { exitCode: 1, stderr: "usage: bb auto-sections forget <thread-id>|--all" };
      }
      return {
        exitCode: 1,
        stderr: "usage: bb auto-sections sweep | forget <thread-id>|--all",
      };
    },
  });
}
