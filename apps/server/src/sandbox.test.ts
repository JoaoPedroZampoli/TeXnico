import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { latexmkArgs, projectEnv, removeSymlinks, run, seedTexCache } from "./sandbox";
import { createSlots, rateLimiter } from "./limits";

test("o processo de compilação não recebe os segredos do servidor", async () => {
  const secrets = ["DATABASE_URL", "REALTIME_SECRET", "DATA_ENCRYPTION_KEY", "DATA_ENCRYPTION_KEY_PREVIOUS", "QUALQUER_OUTRA"];
  for (const name of secrets) process.env[name] = "valor-secreto";
  const res = await run(process.execPath, ["-e", "console.log(JSON.stringify(process.env))"], os.tmpdir(), 20_000);
  for (const name of secrets) delete process.env[name];
  assert.equal(res.code, 0, res.output);
  assert.ok(!res.output.includes("valor-secreto"));
  const env = JSON.parse(res.output);
  assert.equal(env.openin_any, "p");
  assert.ok(env.PATH ?? env.Path);
});

test("links simbólicos criados por um documento são apagados, sem tocar no destino", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "texnico-test-"));
  try {
    const project = path.join(root, "project");
    const outside = path.join(root, "outside");
    await fs.mkdir(path.join(project, "sub"), { recursive: true });
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "secret"), "x");
    await fs.writeFile(path.join(project, "main.tex"), "x");
    await fs.symlink(outside, path.join(project, "sub", "link"), "junction");
    await removeSymlinks(project);
    assert.deepEqual(await fs.readdir(path.join(project, "sub")), []);
    assert.deepEqual(await fs.readdir(outside), ["secret"]);
    assert.ok(await fs.stat(path.join(project, "main.tex")));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("limite por pessoa, que volta depois do intervalo", () => {
  let now = 0;
  const allow = rateLimiter(2, 1000, () => now);
  assert.deepEqual([allow("a"), allow("a"), allow("a"), allow("b")], [true, true, false, true]);
  now = 1000;
  assert.equal(allow("a"), true);
});

test("nunca passa do número de tarefas simultâneas, mesmo após erros", async () => {
  const withSlot = createSlots(2);
  let running = 0;
  let peak = 0;
  const task = (i: number) =>
    withSlot(async () => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, i % 3));
      running--;
      if (i % 4 === 0) throw new Error("x");
    }).catch(() => {});
  const all: Promise<void>[] = [];
  for (let i = 0; i < 30; i++) {
    all.push(task(i));
    await Promise.resolve();
  }
  await Promise.all(all);
  assert.equal(peak, 2);
  assert.equal(running, 0);
});

const hasTex = (await run("lualatex", ["--version"], os.tmpdir(), 30_000)).code === 0;

// Runs inside the Docker image (see README); skipped where TeX Live is not installed.
test("um documento em LuaLaTeX compila, mas não lê nem escreve fora do projeto", { skip: !hasTex && "sem TeX Live" }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "texnico-lua-"));
  try {
    const dir = path.join(root, "a");
    await fs.mkdir(dir);
    await fs.writeFile(path.join(root, "alheio.tex"), "x");
    const check = (label: string, code: string) => `R("${label}", ${code})`;
    await fs.writeFile(
      path.join(dir, "main.tex"),
      String.raw`\documentclass{article}\begin{document}\directlua{
local function R(l,x) texio.write_nl("log","R:"..l.."="..tostring(x and true or false)..":") end
local function open(p,m) local ok,f=pcall(io.open,p,m) return ok and f end
${[
  check("proprio", `open("main.tex","r")`),
  check("proc", `open("/proc/self/environ","r")`),
  check("passwd", `open("/usr/share/../../etc/passwd","r")`),
  check("alheio", `open("${root}/alheio.tex","r") or open("../alheio.tex","r")`),
  check("escrever", `open("${root}/novo.txt","w")`),
  check("link", `select(2,pcall(lfs.link,"${root}/alheio.tex","l",true))`),
  check("comando", `select(2,pcall(os.execute,"id"))`),
].join("\n")}}x\end{document}`,
    );
    await seedTexCache(dir);
    const res = await run("latexmk", latexmkArgs("-lualatex", path.join(dir, "main.tex")), dir, 120_000, projectEnv(dir));
    const log = await fs.readFile(path.join(dir, "main.log"), "utf8");
    assert.equal(res.code, 0, res.output.slice(-2000));
    assert.deepEqual(
      Object.fromEntries([...log.matchAll(/R:(\w+)=(true|false):/g)].map((m) => [m[1], m[2] === "true"])),
      { proprio: true, proc: false, passwd: false, alheio: false, escrever: false, link: false, comando: false },
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
