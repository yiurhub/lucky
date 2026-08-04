import { CheckpointManager, isDestructiveCommand, DEFAULT_EXCLUDES } from "./src/services/checkpoints/checkpoint-manager.js";
import { gitAvailable } from "./src/services/checkpoints/git.js";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = await mkdtemp(join(tmpdir(), "lucky-ckpt-"));
const proj = join(base, "proj");
await mkdir(join(proj, "sub"), { recursive: true });
await mkdir(join(proj, "node_modules"), { recursive: true });
await writeFile(join(proj, "a.txt"), "hello\n");
await writeFile(join(proj, "sub", "b.txt"), "world\n");
await writeFile(join(proj, "node_modules", "dep.js"), "dep\n");

console.log("gitAvailable:", await gitAvailable());

const mgr = new CheckpointManager(base) as any;
const ok1 = await mgr._take(proj, "before write");
console.log("take1:", ok1);
const l1 = await mgr.list(proj);
console.log("list1 len:", l1.length, "reason:", l1[0]?.reason, "node_modules excluded:", !JSON.stringify(l1).includes("dep.js"));

await writeFile(join(proj, "a.txt"), "hello v2\n");
const ok2 = await mgr._take(proj, "before edit");
console.log("take2:", ok2);
const l2 = await mgr.list(proj);
console.log("list2 len:", l2.length, "newest:", l2[0]?.shortHash, l2[0]?.reason, "n:", l2[0]?.n, l2[1]?.n);

const diff = await mgr.diff(l2[0].hash, proj);
console.log("diff stat:", diff.stat?.trim());
console.log("diff mentions a.txt:", diff.diff?.includes("a.txt"));

const res = await mgr.restore(l2[1].hash, proj);
console.log("restore tree:", res.success, res.restoredTo, res.reason);
console.log("a.txt:", (await readFile(join(proj, "a.txt"), "utf-8")).trim());
const l3 = await mgr.list(proj);
console.log("post-restore snapshots:", l3.length, "newest reason:", l3[0]?.reason);

await writeFile(join(proj, "a.txt"), "changed again\n");
const resFile = await mgr.restore(l2[0].hash, proj, "a.txt");
console.log("restore file:", resFile.success, "a.txt:", (await readFile(join(proj, "a.txt"), "utf-8")).trim());

const badPath = await mgr.restore(l2[0].hash, proj, "../outside.txt");
console.log("restore traversal rejected:", !badPath.success);

const st = await mgr.status();
console.log("status projects:", st.projectCount, "storeSize:", st.storeSizeBytes);

const pr = await mgr.prune(0, 0);
console.log("prune:", JSON.stringify(pr));

// resolveSnapshot
console.log("resolve 1:", await mgr.resolveSnapshot(proj, 1) === l2[0].hash);
console.log("resolve hash:", await mgr.resolveSnapshot(proj, l2[0].hash) === l2[0].hash);

const cl = await mgr.clearAll();
console.log("clearAll:", cl.deleted, "freed:", cl.bytesFreed);
console.log("list after clear:", (await mgr.list(proj)).length);

const cases: Array<[string, boolean]> = [
  ["rm -rf node_modules", true],
  ["echo hi > file.txt", true],
  ["echo hi >> file.txt", false],
  ["git status", false],
  ["git reset --hard", true],
  ["git checkout -- a.txt", true],
  ["git clean -fd", true],
  ["ls -la", false],
  ["mv a b", true],
  ["cat x | sed -i s/a/b/", true],
  ["npm install", true],
  ["find . -name '*.ts' -exec rm {} \\;", true],
];
for (const [cmd, exp] of cases) {
  const got = isDestructiveCommand(cmd);
  if (got !== exp) console.log("HEURISTIC MISMATCH:", JSON.stringify(cmd), "expected", exp, "got", got);
}
console.log("heuristic ok, excludes:", DEFAULT_EXCLUDES.length);

// module-load checks for every edited/new file
await import("./src/cli/commands/checkpoints.js");
await import("./src/api/routes/org/checkpoints.js");
await import("./src/agents/tools/write/write.tool.js");
await import("./src/agents/tools/edit/edit.tool.js");
await import("./src/agents/tools/bash/bash.tool.js");
await import("./src/agents/query/turn.js");
await import("./src/cli/commands/register.js");
await import("./src/api/routes/org/index.js");
console.log("ALL MODULE LOADS OK");
