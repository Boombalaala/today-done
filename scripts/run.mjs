import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const companionRoot = path.join(root, "companion");
const mode = process.argv[2];
const executable = (name) => process.platform === "win32" ? `${name}.cmd` : name;
const sharedEnvironment = {
  ...process.env,
  GOCACHE: path.join(tmpdir(), "today-done-go-cache"),
  WRANGLER_LOG_PATH: path.join(root, ".wrangler", "wrangler.log"),
};

const commands = {
  dev: {
    command: executable("vinext"),
    args: ["dev", "--port", "17616"],
    cwd: root,
  },
  build: {
    command: executable("vinext"),
    args: ["build"],
    cwd: root,
  },
  start: {
    command: executable("vinext"),
    args: ["start"],
    cwd: root,
  },
  companion: {
    command: "go",
    args: ["run", "."],
    cwd: companionRoot,
    environment: {
      TODAY_DID_STATE_PATH: path.join(root, "work", "companion-state.json"),
    },
  },
  "test:companion": {
    command: "go",
    args: ["test", "./..."],
    cwd: companionRoot,
  },
};

const selected = commands[mode];
if (!selected) {
  console.error(`Unknown run mode: ${mode ?? ""}`);
  process.exitCode = 1;
} else {
  const child = spawn(selected.command, selected.args, {
    cwd: selected.cwd,
    env: { ...sharedEnvironment, ...selected.environment },
    stdio: "inherit",
  });

  child.on("error", (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on("exit", (code, signal) => {
    if (signal) {
      console.error(`Process stopped by ${signal}.`);
      process.exitCode = 1;
      return;
    }
    process.exitCode = code ?? 1;
  });

  process.on("SIGINT", () => child.kill("SIGINT"));
  process.on("SIGTERM", () => child.kill("SIGTERM"));
}
