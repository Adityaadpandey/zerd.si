// Where the books live on disk: one JSON line per payment, plus a small file of agents that have been retired.
// Plain files on purpose: you can `cat data/ledger.jsonl` and see exactly what the dashboard is adding up.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/// `onAdd(line)` is called after each new ledger line is saved, e.g. to mirror it to Hedera (see hcs.mjs).
export function openStore(dir, onAdd = () => {}) {
  mkdirSync(dir, { recursive: true });
  const ledgerFile = join(dir, "ledger.jsonl");
  const retiredFile = join(dir, "retired.json");
  const read = (f, fallback) => (existsSync(f) ? readFileSync(f, "utf8") : fallback);
  const entries = read(ledgerFile, "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const retired = new Set(JSON.parse(read(retiredFile, "[]")));
  return {
    entries: () => entries,
    /// Example: add({agent: "audit", kind: "revenue", tinybar: 200000000, tx: "0.0.5@1.2"})
    add(e) {
      const line = { t: new Date().toISOString(), ...e };
      entries.push(line);
      appendFileSync(ledgerFile, JSON.stringify(line) + "\n");
      onAdd(line);
      return line;
    },
    dir,
    isRetired: (name) => retired.has(name),
    retire(name, why) {
      if (retired.has(name)) return;
      retired.add(name);
      writeFileSync(retiredFile, JSON.stringify([...retired]));
      this.add({ agent: name, kind: "retired", tinybar: 0, note: why });
    },
    retiredNames: () => [...retired],
  };
}
