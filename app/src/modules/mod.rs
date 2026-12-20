use axum::Router;
use utoipa::openapi::OpenApi;

use crate::state::AppState;

pub mod accounts;
pub mod agents;
pub mod audit;
pub mod auth;
pub mod backups;
pub mod bootstrap;
pub(crate) mod common;
pub mod environments;
pub mod grants;
pub mod groups;
pub mod health;
pub mod instance;
pub mod mcp;
pub(crate) mod openbao;
pub mod projects;
pub mod roles;
pub mod runtime;
pub mod secrets;
pub(crate) mod sharing;
pub mod sso;
pub mod tokens;
pub mod users;

pub fn routes(state: &AppState) -> Router<AppState> {
  Router::new()
    .merge(health::routes())
    .merge(mcp::routes())
    .merge(sharing::routes(state))
    .merge(openbao::routes(state))
    .merge(bootstrap::routes())
    .merge(auth::routes())
    .merge(projects::routes())
    .merge(environments::routes())
    .merge(secrets::routes())
    .merge(runtime::routes())
    .merge(tokens::routes())
    .merge(audit::routes())
    .merge(instance::routes())
    .merge(backups::routes())
    .merge(users::routes())
    .merge(agents::routes())
    .merge(sso::routes(state))
    .merge(grants::routes())
    .merge(groups::routes())
    .merge(tokens::personal::routes())
    .merge(roles::routes())
}

pub fn openapi() -> OpenApi {
  let mut doc = health::doc::build();
  doc.merge(mcp::openapi());
  doc.merge(sharing::openapi());
  doc.merge(bootstrap::doc::build());
  doc.merge(auth::doc::build());
  doc.merge(projects::doc::build());
  doc.merge(environments::doc::build());
  doc.merge(secrets::doc::build());
  doc.merge(runtime::doc::build());
  doc.merge(tokens::doc::build());
  doc.merge(audit::doc::build());
  doc.merge(instance::doc::build());
  doc.merge(backups::doc::build());
  doc.merge(users::doc::build());
  doc.merge(agents::doc::build());
  doc.merge(sso::doc::build());
  doc.merge(grants::doc::build());
  doc.merge(groups::doc::build());
  doc.merge(tokens::personal::doc::build());
  doc.merge(roles::doc::build());
  doc
}
