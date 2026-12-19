pub(crate) const AFTER_HELP: &str = "\
Quickstart:
  dopbase server setup                     # initialize the local instance once
  dopbase server start                     # start on http://localhost:8840, Ctrl+C stops it
  dopbase login                            # authenticate with the active server
  dopbase init myapp/dev --from .env       # create a project + environment from a secrets file
  dopbase secret set myapp/dev API_KEY     # prompts for the value, the web UI works too
  dopbase run myapp/dev -- node server.js  # run with secrets injected as env vars

Common server options:
  --host <HOST>    Bind host (default: 127.0.0.1)
  --port <PORT>    Listen port (default: 8840)
  --no-web-ui      Disable the web UI for server start

Run 'dopbase help <command>' for details on any command.
";

/// A macro, not a const, so `concat!` can extend it for `run`.
macro_rules! environment_arg_help {
  () => {
    "Existing environment reference: an environment ID or \
PROJECT_REF/ENVIRONMENT_NAME. PROJECT_REF can be a project ID or name. For example: payment-service/production."
  };
}

pub(crate) const ENVIRONMENT_ARG_HELP: &str = environment_arg_help!();
pub(crate) const SECRET_TARGET_HELP: &str = concat!(
  environment_arg_help!(),
  " Append /FOLDER/PATH to select a nested folder, for example payment-service/production/services/api."
);
pub(crate) const RUN_ENVIRONMENT_ARG_HELP: &str = concat!(
  environment_arg_help!(),
  " Append /FOLDER/PATH to select a nested folder. With a runner token, leave it out to use the root of the token's own environment."
);
