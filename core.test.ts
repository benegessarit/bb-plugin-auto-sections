import { describe, expect, it } from "vitest";
import { runSweep, taskKeyPrefix, type SweepPorts } from "./core";

describe("taskKeyPrefix", () => {
  it("matches tasks-plugin titles (spaced middle dot)", () => {
    expect(taskKeyPrefix("HOPS-5 · Pilot 4")).toBe("HOPS");
    expect(taskKeyPrefix("TA-2 · Build bb session highlights stash")).toBe("TA");
    expect(taskKeyPrefix("A-1 · single-letter tasks project")).toBe("A");
  });

  it("matches a bare key as the whole title (2+ char prefix only)", () => {
    expect(taskKeyPrefix("TA-1")).toBe("TA");
    expect(taskKeyPrefix("  TA-1  ")).toBe("TA");
    expect(taskKeyPrefix("F-16")).toBeNull();
    expect(taskKeyPrefix("W-2")).toBeNull();
  });

  it("rejects other separators — the tasks plugin never emits them", () => {
    expect(taskKeyPrefix("TA-1: fix the flake")).toBeNull();
    expect(taskKeyPrefix("TA-1 — fix the flake")).toBeNull();
    expect(taskKeyPrefix("TA-1 - fix the flake")).toBeNull();
  });

  it("rejects auto-titler shapes like W-2 / COVID-19 / SHA-256", () => {
    expect(taskKeyPrefix("W-2: tax filing checklist")).toBeNull();
    expect(taskKeyPrefix("COVID-19: vaccine research")).toBeNull();
    expect(taskKeyPrefix("SHA-256 — hashing plan")).toBeNull();
    expect(taskKeyPrefix("HTTP-2 support for the proxy")).toBeNull();
    expect(taskKeyPrefix("TA-1-fix compound")).toBeNull();
  });

  it("rejects lowercase, digit-first, overlong, and missing titles", () => {
    expect(taskKeyPrefix("ta-1 · x")).toBeNull();
    expect(taskKeyPrefix("2FA-1 · x")).toBeNull();
    expect(taskKeyPrefix("ABCDEFGHIJK-1 · x")).toBeNull(); // 11-char prefix
    expect(taskKeyPrefix(null)).toBeNull();
    expect(taskKeyPrefix(undefined)).toBeNull();
    expect(taskKeyPrefix("")).toBeNull();
  });
});

interface FakeWorld {
  ports: SweepPorts;
  sections: Array<{ id: string; name: string }>;
  moves: Array<{ threadId: string; sectionId: string }>;
  markers: Map<string, { sectionId: string; prefix: string }>;
  createCalls: string[];
}

function makeWorld(args: {
  threads: Array<{ id: string; title: string | null }>;
  sections?: Array<{ id: string; name: string }>;
  filed?: string[];
  createBehavior?: (name: string) => { id: string };
}): FakeWorld {
  const sections = args.sections ?? [];
  const world: FakeWorld = {
    sections,
    moves: [],
    markers: new Map(),
    createCalls: [],
    ports: {
      listUnsectionedThreads: async () => args.threads,
      listSections: async () => [...sections],
      createSection: async (name) => {
        world.createCalls.push(name);
        if (args.createBehavior) return args.createBehavior(name);
        const section = { id: `sec_${name.toLowerCase()}`, name };
        sections.push(section);
        return section;
      },
      setThreadSection: async (threadId, sectionId) => {
        world.moves.push({ threadId, sectionId });
      },
      listFiledThreadIds: async () => new Set(args.filed ?? []),
      markFiled: async (threadId, info) => {
        world.markers.set(threadId, info);
      },
      log: () => {},
    },
  };
  return world;
}

describe("runSweep", () => {
  it("files matching threads, creating each section once", async () => {
    const world = makeWorld({
      threads: [
        { id: "t1", title: "TA-1 · one" },
        { id: "t2", title: "TA-2 · two" },
        { id: "t3", title: "no key here" },
        { id: "t4", title: null },
      ],
    });
    const result = await runSweep(world.ports);
    expect(result).toEqual({ filed: 2, skipped: 0 });
    expect(world.createCalls).toEqual(["TA"]);
    expect(world.moves).toEqual([
      { threadId: "t1", sectionId: "sec_ta" },
      { threadId: "t2", sectionId: "sec_ta" },
    ]);
    expect(world.markers.get("t1")).toEqual({ sectionId: "sec_ta", prefix: "TA" });
  });

  it("reuses an existing section, matching case-insensitively", async () => {
    const world = makeWorld({
      threads: [{ id: "t1", title: "HOPS-9 · nine" }],
      sections: [{ id: "sec_existing", name: "Hops" }],
    });
    await runSweep(world.ports);
    expect(world.createCalls).toEqual([]);
    expect(world.moves).toEqual([{ threadId: "t1", sectionId: "sec_existing" }]);
  });

  it("skips threads already filed once (manual un-sectioning sticks)", async () => {
    const world = makeWorld({
      threads: [{ id: "t1", title: "TA-1 · one" }],
      filed: ["t1"],
    });
    const result = await runSweep(world.ports);
    expect(result).toEqual({ filed: 0, skipped: 1 });
    expect(world.moves).toEqual([]);
    expect(world.markers.size).toBe(0);
  });

  it("recovers when section creation loses a duplicate-name race", async () => {
    const world = makeWorld({
      threads: [{ id: "t1", title: "TA-1 · one" }],
      createBehavior: () => {
        // Simulate the server rejecting a duplicate created moments earlier —
        // and the re-list now seeing the winner.
        world.sections.push({ id: "sec_winner", name: "TA" });
        throw new Error("duplicate section name");
      },
    });
    await runSweep(world.ports);
    expect(world.moves).toEqual([{ threadId: "t1", sectionId: "sec_winner" }]);
  });

  it("rethrows a create failure that is not a lost race", async () => {
    const world = makeWorld({
      threads: [{ id: "t1", title: "TA-1 · one" }],
      createBehavior: () => {
        throw new Error("server exploded");
      },
    });
    await expect(runSweep(world.ports)).rejects.toThrow("server exploded");
    expect(world.moves).toEqual([]);
    expect(world.markers.size).toBe(0);
  });
});
