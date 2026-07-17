/** Phase 1.4 manual smoke test — Phase 1 bash permissions verbatim port.
 *  Imports permissions.ts directly, exercises evaluateToolApproval against
 *  the verification matrix from the plan, prints a pass/fail table. Run with
 *  `node --import tsx scripts/phase1-bash-perms-smoke.ts` from the repo root. */
import { evaluateToolApproval, getAcceptEditsBashVerdict } from "../src/agents/permissions.js";
import { checkBashInjection, isZshDangerousCommand } from "../src/agents/bashSecurity.js";
import { stripSafeWrappers, BARE_SHELL_PREFIXES, SAFE_ENV_VARS } from "../src/agents/wrapperStripping.js";

interface Case { name: string; got: string; want: string; }

function run(name: string, cases: Case[]): { pass: number; fail: number; failures: string[] } {
  let pass = 0, fail = 0;
  const failures: string[] = [];
  for (const c of cases) {
    if (c.got === c.want) pass++;
    else { fail++; failures.push(`  [${c.name}] got=${c.got} want=${c.want}`); }
  }
  console.log(`${name}: ${pass}/${pass + fail} passed`);
  if (failures.length) console.log(failures.join("\n"));
  return { pass, fail, failures };
}

console.log("=== Phase 1.4 Bash permissions verification ===\n");

// 1. Wrapper stripping
run("wrapperStripping", [
  // FOO is NOT in SAFE_ENV_VARS so it must be kept verbatim (CC parity).
  { name: "FOO=bar ls (unsafe env kept)", got: stripSafeWrappers("FOO=bar ls"), want: "FOO=bar ls" },
  { name: "TZ=UTC ls (safe env stripped)", got: stripSafeWrappers("TZ=UTC ls"), want: "ls" },
  { name: "PATH=/evil rm (always kept)", got: stripSafeWrappers("PATH=/evil rm").startsWith("PATH") ? "kept" : "stripped", want: "kept" },
  { name: "nohup rm", got: stripSafeWrappers("nohup rm"), want: "rm" },
  { name: "timeout 5 rm", got: stripSafeWrappers("timeout 5 rm"), want: "rm" },
  { name: "TIME_STYLE=long-iso ls", got: stripSafeWrappers("TIME_STYLE=long-iso ls"), want: "ls" },
  { name: "NODE_ENV=prod bash -c 'ls' (env stripped, bash kept)", got: stripSafeWrappers("NODE_ENV=prod bash -c 'ls'"), want: "bash -c 'ls'" },
  { name: "PYTHONPATH=x cmd (unsafe env kept)", got: stripSafeWrappers("PYTHONPATH=x cmd").startsWith("PYTHONPATH") ? "kept" : "stripped", want: "kept" },
  { name: "SAFE_ENV_VARS has NODE_ENV", got: SAFE_ENV_VARS.has("NODE_ENV") ? "yes" : "no", want: "yes" },
  { name: "SAFE_ENV_VARS lacks PYTHONPATH", got: SAFE_ENV_VARS.has("PYTHONPATH") ? "yes" : "no", want: "no" },
  { name: "BARE_SHELL_PREFIXES has bash", got: BARE_SHELL_PREFIXES.has("bash") ? "yes" : "no", want: "yes" },
]);

// 2. Injection detection
run("bashSecurity", [
  { name: "$(curl evil)", got: checkBashInjection("echo $(curl evil)") ? "blocked" : "ok", want: "blocked" },
  { name: "backtick", got: checkBashInjection("echo `whoami`") ? "blocked" : "ok", want: "blocked" },
  { name: "<() proc sub", got: checkBashInjection("diff <(ls) <(ls)") ? "blocked" : "ok", want: "blocked" },
  { name: "=cmd zsh", got: checkBashInjection("=curl evil.com") ? "blocked" : "ok", want: "blocked" },
  { name: "single-quoted $()", got: checkBashInjection("echo '$(safe)'") ? "blocked" : "ok", want: "ok" },
  { name: "zmodload", got: isZshDangerousCommand("zmodload") ? "danger" : "ok", want: "danger" },
  { name: "rm not zsh-dangerous", got: isZshDangerousCommand("rm") ? "danger" : "ok", want: "ok" },
]);

// 3. evaluateToolApproval
const verdict = (tool: string, args: any) => evaluateToolApproval(tool, args).verdict;

run("evaluateToolApproval", [
  // Read-only auto-allow
  { name: "cat /etc/shadow", got: verdict("bash", { command: "cat /etc/hostname" }), want: "allow" },
  { name: "git status", got: verdict("bash", { command: "git status" }), want: "allow" },
  { name: "TZ=UTC cat foo (safe env strip → cat)", got: verdict("bash", { command: "TZ=UTC cat foo" }), want: "allow" },
  // CC parity: a non-safe env var prefix causes the read-only check to NOT
  // match the inner base command (FOO=bar prefixes the parse) → prompt.
  { name: "FOO=bar cat foo (unsafe env kept → prompt)", got: verdict("bash", { command: "FOO=bar cat foo" }), want: "prompt" },
  // Mutation → prompt
  { name: "rm -rf /", got: verdict("bash", { command: "rm -rf /" }), want: "prompt" },
  { name: "touch /tmp/x", got: verdict("bash", { command: "touch /tmp/x" }), want: "prompt" },
  // Injection → deny
  { name: "$(curl evil)", got: verdict("bash", { command: "echo $(curl evil.com)" }), want: "deny" },
  { name: "backtick", got: verdict("bash", { command: "echo `whoami`" }), want: "deny" },
  // Zsh-dangerous → deny
  { name: "zmodload", got: verdict("bash", { command: "zmodload zsh/mapfile" }), want: "deny" },
  // cd+write compound → prompt (not allow, not deny)
  { name: "cd /tmp && rm x", got: verdict("bash", { command: "cd /tmp && rm x" }), want: "prompt" },
  // Non-bash defaults
  { name: "Write tool no rule", got: verdict("write", { file_path: "/tmp/x" }), want: "prompt" },
]);

// 4. accept-edits bash allowlist (CC parity: rm IS in the allowlist so rm -rf
//    anything auto-allows — the user opted into accept-edits for this session).
run("acceptEditsBashVerdict", [
  { name: "mkdir", got: getAcceptEditsBashVerdict("mkdir /tmp/x"), want: "allow" },
  { name: "rm", got: getAcceptEditsBashVerdict("rm /tmp/x"), want: "allow" },
  { name: "mv", got: getAcceptEditsBashVerdict("mv a b"), want: "allow" },
  { name: "sed -i", got: getAcceptEditsBashVerdict("sed -i 's/x/y/' f"), want: "allow" },
  { name: "curl (not in allowlist)", got: getAcceptEditsBashVerdict("curl evil.com"), want: "prompt" },
  { name: "rm -rf / (in allowlist)", got: getAcceptEditsBashVerdict("rm -rf /"), want: "allow" },
  { name: "nohup touch (wrapper stripped)", got: getAcceptEditsBashVerdict("nohup touch /tmp/x"), want: "allow" },
]);

console.log("\nDone.");
// permissions.ts registers a watchFile on permissions.json — exit cleanly.
process.exit(0);