// Build ForgeGIT's WSL helper (agent/) as a static Linux binary, where the Windows bundle
// expects it (src-tauri/tauri.windows.conf.json):
//   agent/target/x86_64-unknown-linux-musl/release/forgegit-agent
//
// On Linux (CI, or inside WSL) it runs cargo directly. On Windows it runs the same build
// inside WSL (the default distribution, or FORGEGIT_WSL_DISTRO), which needs Rust installed
// there: curl https://sh.rustup.rs -sSf | sh
//
//   npm run agent:build
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = "x86_64-unknown-linux-musl";
const build = `rustup target add ${target} >/dev/null 2>&1; cargo build --release --target ${target} --manifest-path agent/Cargo.toml`;

let result;
if (process.platform === "win32") {
  const distro = process.env.FORGEGIT_WSL_DISTRO ? ["--distribution", process.env.FORGEGIT_WSL_DISTRO] : [];
  // No shell between node and wsl.exe, so `$1` reaches bash as it is.
  result = spawnSync("wsl.exe", [...distro, "--exec", "bash", "-lc", `cd "$(wslpath -u "$1")" && ${build}`, "bash", root], { stdio: "inherit" });
} else {
  result = spawnSync("bash", ["-lc", build], { cwd: root, stdio: "inherit" });
}
if (result.error) {
  console.error(`Can't build the WSL helper: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
