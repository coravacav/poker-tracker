import { createId } from "../../state/seedGame";

/**
 * Request ids for Chips entries, one per draft, kept by a parent that outlives
 * the tab: a retry of the same entry (even after switching tabs) reuses its
 * id, so a reply lost on the way back can't record it twice.
 */
export function createChipsRequestIds() {
  const ids = new Map<string, string>();
  return {
    idFor(draftKey: string): string {
      let id = ids.get(draftKey);
      if (!id) {
        id = createId("chips");
        ids.set(draftKey, id);
      }
      return id;
    },
    /** Forget every id once an entry is sent, so the next one is new. */
    clear() {
      ids.clear();
    }
  };
}

export type ChipsRequestIds = ReturnType<typeof createChipsRequestIds>;
