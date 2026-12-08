mod auth;
pub(crate) mod backlog;
mod catalog;
pub(crate) mod config;
pub(crate) mod control;
mod diagnostics;
mod http;
pub(crate) mod redact;
pub(crate) mod tasks;
mod tool_call;

pub use config::Config;
pub use http::serve;

#[cfg(test)]
mod opencode_tests;
