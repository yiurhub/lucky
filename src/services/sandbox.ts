import { Sandbox, type CommandResult, type SandboxCreateOpts } from "e2b";
import { getE2bApiKey } from "../config/index.js";
import { createFsFromVolume, Volume } from "memfs";
import createLogger from "../utils/logger.js";

const log = createLogger("sandbox");

/** Sandbox namespace prefix - system-managed isolation */
const SANDBOX_HOME = "/home/user";
const SANDBOX_PREFIX = `${SANDBOX_HOME}/sandbox`;

interface ExecutionResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface NamespaceSandbox {
  sandbox: Sandbox;
  sandboxId: string;
  sessionId: string;
  namespaceDir: string;
  createdAt: number;
}

// Active namespace sandboxes - hard isolated per session
const namespaces: Record<string, NamespaceSandbox> = {};
// memfs cache layer mirrors sandbox filesystem
const memfsCaches: Record<string, ReturnType<typeof createFsFromVolume>> = {};

/**
 * Get or create memfs cache for a session namespace
 */
function getMemfsCache(sessionId: string) {
  if (!memfsCaches[sessionId]) {
    const vol = new Volume();
    memfsCaches[sessionId] = createFsFromVolume(vol);
    memfsCaches[sessionId].mkdirSync("/", { recursive: true });
  }
  return memfsCaches[sessionId];
}

/**
 * Create a hard-isolated sandbox namespace for a session.
 * The sandbox creates: /home/user/sandbox/{sessionId}/
 * All commands run inside this namespace directory.
 */
export async function createNamespace(sessionId: string): Promise<string | null> {
  const apiKey = getE2bApiKey();
  if (!apiKey) {
    log.error("E2B API key not configured");
    return null;
  }

  if (namespaces[sessionId]) {
    return namespaces[sessionId].sandboxId;
  }

  try {
    const sandbox = await Sandbox.create({ apiKey });
    const namespaceDir = `${SANDBOX_PREFIX}/${sessionId}`;

    // System creates the isolated namespace directories
    await sandbox.commands.run(`mkdir -p ${namespaceDir}`, {});
    await sandbox.commands.run(`mkdir -p ${namespaceDir}/workspace`, {});
    await sandbox.commands.run(`mkdir -p ${namespaceDir}/data`, {});
    await sandbox.commands.run(`mkdir -p ${namespaceDir}/tmp`, {});
    await sandbox.commands.run(`mkdir -p ${namespaceDir}/output`, {});

    // Initialize git in sandbox workspace
    await sandbox.commands.run(`cd ${namespaceDir}/workspace && git init`, {});

    // Set sandbox environment for all subsequent commands
    await sandbox.commands.run(`echo "export SANDBOX_HOME=${SANDBOX_HOME}" >> ~/.bashrc`, {});
    await sandbox.commands.run(`echo "export NAMESPACE=${namespaceDir}" >> ~/.bashrc`, {});
    await sandbox.commands.run(`echo "export WORKSPACE=${namespaceDir}/workspace" >> ~/.bashrc`, {});

    namespaces[sessionId] = {
      sandbox,
      sandboxId: sandbox.sandboxId,
      sessionId,
      namespaceDir,
      createdAt: Date.now(),
    };

    // Init memfs cache
    getMemfsCache(sessionId);

    log.info(`Namespace created: ${namespaceDir} for session ${sessionId}`);
    return sandbox.sandboxId;
  } catch (error) {
    log.error(`Failed to create namespace: ${error}`);
    return null;
  }
}

/**
 * Execute code/command inside sandbox namespace (hard isolated).
 * All commands run in: /home/user/sandbox/{sessionId}/workspace/
 */
export async function executeInNamespace(
  sessionId: string,
  code: string,
  language: "python" | "javascript" | "bash" = "bash",
  workingDir?: string
): Promise<ExecutionResult | null> {
  const ns = namespaces[sessionId];
  if (!ns) {
    log.error(`No namespace for session ${sessionId}`);
    return null;
  }

  const wsDir = workingDir || `${ns.namespaceDir}/workspace`;

  try {
    const cmdMap: Record<string, string> = {
      python: `cd ${wsDir} && python3 -c "${code.replace(/"/g, '\\"')}"`,
      javascript: `cd ${wsDir} && node -e "${code.replace(/"/g, '\\"')}"`,
      bash: `cd ${wsDir} && ${code}`,
    };

    const result: CommandResult = await ns.sandbox.commands.run(cmdMap[language], {});
    log.info(`[${sessionId}] Executed ${language} in namespace`);

    return {
      stdout: result.stdout || "",
      stderr: result.stderr || "",
      exitCode: result.exitCode || 0,
    };
  } catch (error) {
    log.error(`Namespace execution failed: ${error}`);
    return null;
  }
}

/**
 * Execute raw command in sandbox namespace
 */
export async function executeCommand(
  sessionId: string,
  command: string
): Promise<ExecutionResult | null> {
  return executeInNamespace(sessionId, command, "bash");
}

/**
 * Write file to sandbox namespace + sync to memfs cache
 */
export async function writeFile(
  sessionId: string,
  path: string,
  content: string
): Promise<boolean> {
  const ns = namespaces[sessionId];
  if (!ns) return false;

  const fullPath = path.startsWith("/") ? path : `${ns.namespaceDir}/workspace/${path}`;

  try {
    // Write to sandbox (base64 encode to avoid shell escaping issues)
    await ns.sandbox.files.write(fullPath, content);

    // Sync to memfs cache
    const memfs = getMemfsCache(sessionId);
    const dir = fullPath.substring(0, fullPath.lastIndexOf("/"));
    if (!memfs.existsSync(dir)) memfs.mkdirSync(dir, { recursive: true });
    memfs.writeFileSync(fullPath, content);

    return true;
  } catch (error) {
    log.error(`Write failed: ${error}`);
    return false;
  }
}

/**
 * Read file from sandbox namespace
 */
export async function readFile(
  sessionId: string,
  path: string
): Promise<string | null> {
  const ns = namespaces[sessionId];
  if (!ns) return null;

  const fullPath = path.startsWith("/") ? path : `${ns.namespaceDir}/workspace/${path}`;

  try {
    const result = await ns.sandbox.files.read(fullPath);
    return result || null;
  } catch {
    // Fall back to memfs cache
    const memfs = getMemfsCache(sessionId);
    try {
      return memfs.readFileSync(fullPath, "utf-8") as string;
    } catch {
      return null;
    }
  }
}

/**
 * List files in sandbox namespace
 */
export async function listFiles(
  sessionId: string,
  dir?: string
): Promise<string[]> {
  const ns = namespaces[sessionId];
  if (!ns) return [];

  const targetDir = dir || `${ns.namespaceDir}/workspace`;

  try {
    const result = await ns.sandbox.commands.run(`find ${targetDir} -type f`, {});
    return result.stdout?.split("\n").filter(Boolean) || [];
  } catch {
    return [];
  }
}

/**
 * Get memfs cache for session (for agent file operations)
 */
export function getSessionFs(sessionId: string) {
  return getMemfsCache(sessionId);
}

/**
 * Kill namespace sandbox and clean up
 */
export async function destroyNamespace(sessionId: string): Promise<boolean> {
  const ns = namespaces[sessionId];
  if (!ns) return true;

  try {
    await ns.sandbox.kill();
    delete namespaces[sessionId];
    if (memfsCaches[sessionId]) delete memfsCaches[sessionId];
    log.info(`Namespace destroyed for session ${sessionId}`);
    return true;
  } catch (error) {
    log.error(`Failed to destroy namespace: ${error}`);
    return false;
  }
}

/**
 * List active namespaces
 */
export function listNamespaces(): string[] {
  return Object.values(namespaces).map(ns => `${ns.sessionId} -> ${ns.namespaceDir} [${ns.sandboxId}]`);
}

/**
 * Check if a namespace exists
 */
export function hasNamespace(sessionId: string): boolean {
  return sessionId in namespaces;
}

export { type ExecutionResult };
