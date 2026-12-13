#![cfg_attr(any(not(debug_assertions), feature = "preview", feature = "site-lab"), windows_subsystem = "windows")]
#[cfg(feature = "site-lab")]
fn main() {
    // The lab has no CLI or MCP mode. Never dispatch into the ordinary archive.
    if std::env::args_os().len() != 1 {
        std::process::exit(2);
    }
    repertica_studio_lib::run();
}

#[cfg(not(feature = "site-lab"))]
fn main() {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    // `Repertica Studio --mcp` runs the local read-only MCP server over STDIO instead of the window.
    if arguments.first().map(String::as_str) == Some("--mcp") {
        std::process::exit(repertica_studio_lib::mcp::main(&arguments[1..]));
    }
    repertica_studio_lib::run();
}
