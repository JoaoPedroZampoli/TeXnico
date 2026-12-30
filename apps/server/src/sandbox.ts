import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

export interface RunResult {
  code: number | null;
  output: string;
  timedOut: boolean;
}

const TEX_ENV = {
  // Hardening: only TeX Live's restricted shell-escape whitelist (epstopdf, bibtex, makeindex…),
  // and no reading/writing outside the project directory.
  shell_escape: "p",
  openin_any: "p",
  openout_any: "p",
  // Do not wrap log lines at 79 chars — makes the log parseable.
  max_print_line: "10000",
  error_line: "254",
  half_error_line: "238",
};

/**
 * Arguments for latexmk. The paranoid mode above also blocks TeX Live's own files, which LuaLaTeX opens by full path.
 * TEXMFOUTPUT allows one more folder: /usr/share, public data that the server cannot write to. Everything else outside
 * the project stays blocked. It is set in the command because latexmk overwrites the variable.
 */
export const latexmkArgs = (engineFlag: string, mainFile: string) => [
  "-norc",
  ...(engineFlag === "-lualatex" ? ["-e", "$lualatex = 'env TEXMFOUTPUT=/usr/share lualatex %O %S';"] : []),
  engineFlag, "-interaction=nonstopmode", "-file-line-error", "-synctex=1", "-f", "-cd", mainFile,
];

export const TEX_CACHE = "texnico-cache";

/** Documents can read environment variables (e.g. os.getenv in LuaLaTeX), so only harmless ones are passed on. */
const ALLOWED_ENV = /^(PATH|HOME|USERPROFILE|LANG|LC_\w+|TZ|TMPDIR|TEMP|TMP|SYSTEMROOT|PATHEXT|TEXMF\w*)$/i;

export function compileEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) if (value !== undefined && ALLOWED_ENV.test(name)) safe[name] = value;
  return { ...safe, ...TEX_ENV };
}

/**
 * Per-project settings: full paths inside `mainDir` are allowed, and the font cache lives there too. The cache holds
 * compiled Lua code, so sharing it would let one project run code in the compilations of another.
 */
export function projectEnv(mainDir: string) {
  const cache = path.join(mainDir, TEX_CACHE);
  return { TEXMF_OUTPUT_DIRECTORY: mainDir, TEXMFVAR: cache, TEXMFCACHE: cache };
}

/** Starts the project's font cache from the one built with the Docker image: building it takes over a minute. */
export async function seedTexCache(mainDir: string, seed = process.env.TEX_CACHE_SEED) {
  const target = path.join(mainDir, TEX_CACHE);
  if (!seed || (await fs.stat(target).then(() => true, () => false))) return;
  await fs.cp(seed, target, { recursive: true }).catch((e) => console.error("[compilação] cache de fontes:", (e as Error).message));
}

export function run(cmd: string, args: string[], cwd: string, timeoutMs: number, extraEnv: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    let output = "";
    let timedOut = false;
    // NODE_ENV is only required by the types; the process does not get it.
    const child = spawn(cmd, args, { cwd, env: { ...compileEnv(), ...extraEnv } as unknown as NodeJS.ProcessEnv, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const killGroup = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
    };
    const append = (b: Buffer) => {
      if (output.length < 400_000) output += b.toString("utf8");
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, output: output + `\n${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      killGroup(); // nothing started by the document may outlive the compilation
      resolve({ code, output, timedOut });
    });
  });
}

/**
 * Deletes every symbolic link under `dir`, without following any. The server never creates them; a document could,
 * to make the server read (as the PDF or the log) or overwrite something outside the project.
 */
export async function removeSymlinks(dir: string): Promise<void> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) await fs.unlink(full);
    else if (entry.isDirectory()) await removeSymlinks(full);
  }
}
