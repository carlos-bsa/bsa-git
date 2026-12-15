// The Rust side, as the frontend calls it: the commands (src-tauri/src/commands.rs) and
// the shapes of what they take and give back. One file per area.
export * from "./accounts";
export * from "./ai";
export * from "./actions";
export * from "./avatars";
export * from "./branches";
export * from "./diagnostics";
export * from "./folders";
export * from "./diff";
export * from "./diffTools";
export * from "./github";
export * from "./history";
export * from "./identity";
export * from "./ssh";
export * from "./install";
export * from "./issues";
export * from "./lfs";
export * from "./mcp";
export * from "./repository";
export * from "./shelves";
export * from "./submodules";
export * from "./engines";
export * from "./window";
export { AppError, asAppError, errorKind, type ErrorKind } from "./invoke";
