use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, MutexGuard};

use super::{capture::Recording, Dictation};

pub(super) struct Session {
    id: String,
    cancel: Arc<AtomicBool>,
    recording: Option<Recording>,
}

impl Dictation {
    fn session_slot(&self) -> MutexGuard<'_, Option<Session>> {
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn reserve(&self, id: &str) -> Result<(), String> {
        let mut slot = self.session_slot();
        if slot.is_some() {
            return Err("Voice input is already in use.".into());
        }
        *slot = Some(Session {
            id: id.to_owned(),
            cancel: Arc::new(AtomicBool::new(false)),
            recording: None,
        });
        Ok(())
    }

    pub(super) fn opened(&self, id: &str, recording: Recording) -> Option<Recording> {
        let mut slot = self.session_slot();
        if let Some(session) = slot
            .as_mut()
            .filter(|s| s.id == id && !s.cancel.load(Ordering::Relaxed))
        {
            session.recording = Some(recording);
            None
        } else {
            Some(recording)
        }
    }

    pub(super) fn begin_transcription(
        &self,
        id: &str,
    ) -> Result<(Recording, Arc<AtomicBool>), String> {
        let mut slot = self.session_slot();
        let session = slot
            .as_mut()
            .filter(|s| s.id == id)
            .ok_or("Not recording.")?;
        let recording = session.recording.take().ok_or("Not recording.")?;
        Ok((recording, session.cancel.clone()))
    }

    pub(super) fn cancel_session(&self, id: &str) -> Option<Recording> {
        let mut slot = self.session_slot();
        let session = slot.as_mut().filter(|s| s.id == id)?;
        session.cancel.store(true, Ordering::Relaxed);
        session.recording.take()
    }

    pub(super) fn release(&self, id: &str) {
        let mut slot = self.session_slot();
        if slot.as_ref().is_some_and(|s| s.id == id) {
            *slot = None;
        }
    }
}
