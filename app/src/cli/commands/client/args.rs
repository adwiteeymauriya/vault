use clap::Subcommand;

pub(crate) const CONNECT_HELP: &str = "\
Examples:
  vault connect https://example.dopbase.dev
  vault connect https://example.dopbase.dev --yes
  vault connect 192.168.1.20:8840
  vault connect local
";
pub(crate) const STATUS_HELP: &str = "\
Examples:
  vault status
  vault status --json
";

/// For a bare `vault client`.
pub(crate) const CLIENT_REMOVED: &str = "\
The `vault client` commands moved to the top level.

Use `vault connect <SERVER>` to pick a server and `vault status` to see it.";
pub(crate) const CONNECT_REMOVED: &str = "\
`vault client connect` is now `vault connect`.

Run `vault connect <SERVER>`, or `vault connect local` for this machine's own server.

No server was saved.";
pub(crate) const STATUS_REMOVED: &str = "\
`vault client status` is now `vault status`.";

/// The old `vault client` subcommands. Each one prints what replaced it
/// and exits with 1, so an old script stops with a pointer, not a usage error.
#[derive(Subcommand, Debug)]
pub enum ClientCommand {
  #[command(about = "Removed: use vault connect", after_help = CONNECT_REMOVED)]
  Connect {
    /// Accepted and ignored, so the notice shows with or without it.
    #[arg(value_name = "SERVER", hide = true)]
    target: Option<String>,
  },
  #[command(about = "Removed: use vault status", after_help = STATUS_REMOVED)]
  Status,
}
