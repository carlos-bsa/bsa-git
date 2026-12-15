// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `bsa-git --mcp`: BSA Git's MCP server for Claude, on stdin and stdout, without a window.
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        bsa_git_lib::mcp::serve();
        return;
    }
    bsa_git_lib::run()
}
