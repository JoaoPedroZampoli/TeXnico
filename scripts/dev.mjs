// Runs the server and the website together, on any system (in Windows' cmd, "a & b" would wait for "a" to end).
import { spawn } from "node:child_process";

const children = ["@texcollab/server", "@texcollab/web"].map((name) =>
  spawn(`npm run dev --workspace=${name}`, { stdio: "inherit", shell: true }),
);
for (const child of children) child.on("exit", (code) => code && (process.exitCode = code));
// Ctrl+C reaches the children through the terminal; wait for them to finish.
process.on("SIGINT", () => {});
