use std::sync::{atomic::AtomicBool, Arc};

use tokio::sync::{Notify, RwLock};
use warpforge_protocol as wire;

use super::{ClientHub, OriginPolicy};

pub(super) struct ServerLifecycle {
    pub(super) owner: wire::DaemonOwner,
    pub(super) quiescing: AtomicBool,
    /// Serializes the safety snapshot against mutations arriving on other
    /// WebSocket connections. Mutations hold a read guard until their daemon
    /// command has been accepted; the update handoff takes the write guard
    /// before it flips `quiescing` and asks the actor for blockers.
    pub(super) mutations: RwLock<()>,
    pub(super) shutdown: Notify,
    pub(super) origins: OriginPolicy,
    pub(super) clients: ClientHub,
    pub(super) settings: Arc<super::settings::Settings>,
    pub(super) browser_grants: crate::daemon::browser::Grants,
}

impl ServerLifecycle {
    pub(super) fn new(owner: wire::DaemonOwner) -> Self {
        Self {
            owner,
            quiescing: AtomicBool::new(false),
            mutations: RwLock::new(()),
            shutdown: Notify::new(),
            origins: OriginPolicy::new(false),
            clients: ClientHub::default(),
            settings: Arc::new(super::settings::Settings::new(
                crate::registry::warpforge_dir(),
            )),
            browser_grants: Default::default(),
        }
    }
}
