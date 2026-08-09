// Pure filing logic, kept free of the plugin API so it unit-tests with plain
// vitest (the official @bb/plugin-sdk/testing harness is monorepo-only).

// Titles are filed in exactly two shapes:
//
//   1. The tasks-plugin shape "KEY-1 · title" — the spaced middle dot is the
//      only separator the tasks plugin ever emits, and requiring it literally
//      keeps auto-generated titles like "W-2: tax filing checklist" or
//      "COVID-19: vaccine research" from spawning junk sections.
//   2. A bare key as the whole title ("TA-7"), restricted to 2+ character
//      prefixes so short real-world names ("F-16", "W-2") never match.
//
// Prefix shape mirrors the tasks plugin's PROJECT_PREFIX_PATTERN
// (/^[A-Z][A-Z0-9]{0,9}$/): 1-10 chars, uppercase, letter-first.
const TASKS_TITLE_RE = /^([A-Z][A-Z0-9]{0,9})-\d+ · /;
const BARE_KEY_TITLE_RE = /^([A-Z][A-Z0-9]{1,9})-\d+$/;

export function taskKeyPrefix(title: string | null | undefined): string | null {
  if (!title) return null;
  const match =
    TASKS_TITLE_RE.exec(title) ?? BARE_KEY_TITLE_RE.exec(title.trim());
  return match ? match[1] : null;
}

export interface SweepPorts {
  listUnsectionedThreads(): Promise<Array<{ id: string; title: string | null }>>;
  listSections(): Promise<Array<{ id: string; name: string }>>;
  createSection(name: string): Promise<{ id: string }>;
  setThreadSection(threadId: string, sectionId: string): Promise<void>;
  listFiledThreadIds(): Promise<Set<string>>;
  markFiled(threadId: string, info: { sectionId: string; prefix: string }): Promise<void>;
  log(message: string): void;
}

export interface SweepResult {
  filed: number;
  skipped: number;
}

export async function runSweep(ports: SweepPorts): Promise<SweepResult> {
  const threads = await ports.listUnsectionedThreads();
  const candidates: Array<{ id: string; title: string | null; prefix: string }> = [];
  for (const thread of threads) {
    const prefix = taskKeyPrefix(thread.title);
    if (prefix) candidates.push({ id: thread.id, title: thread.title, prefix });
  }
  if (candidates.length === 0) return { filed: 0, skipped: 0 };

  const filedIds = await ports.listFiledThreadIds();
  // Case-insensitive matching so an existing user section "Hops" is adopted
  // for prefix "HOPS" instead of creating a near-duplicate beside it.
  const sectionsByFold = new Map(
    (await ports.listSections()).map((section) => [
      section.name.toUpperCase(),
      section.id,
    ]),
  );

  async function ensureSection(prefix: string): Promise<string> {
    const known = sectionsByFold.get(prefix);
    if (known) return known;
    let id: string;
    try {
      id = (await ports.createSection(prefix)).id;
      ports.log(`created section "${prefix}" (${id})`);
    } catch (error) {
      // Duplicate-name race: someone created it between our list and create
      // (the server rejects duplicates). Re-list and use theirs.
      const existing = (await ports.listSections()).find(
        (section) => section.name.toUpperCase() === prefix,
      );
      if (!existing) throw error;
      id = existing.id;
    }
    sectionsByFold.set(prefix, id);
    return id;
  }

  let filed = 0;
  let skipped = 0;
  for (const { id, title, prefix } of candidates) {
    if (filedIds.has(id)) {
      skipped += 1;
      continue;
    }
    const sectionId = await ensureSection(prefix);
    // Move before marker: a crash between the two loses only the marker (the
    // thread is already sectioned, so sweeps skip it; a later manual drag-out
    // could be re-filed once). Marker-first would be worse — a crash would
    // permanently pin an unfiled thread as "filed".
    await ports.setThreadSection(id, sectionId);
    await ports.markFiled(id, { sectionId, prefix });
    ports.log(`filed ${id} ("${title}") into "${prefix}"`);
    filed += 1;
  }
  return { filed, skipped };
}
