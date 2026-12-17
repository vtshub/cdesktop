//! cdesktop: messages the user sends while a turn is running, delivered into that turn.
//!
//! An executor that can take a user message mid-turn (Claude Code over stream-json) hands back a sender in
//! `SpawnedChild::user_input`; the container registers it under the execution process id, and the
//! `/sessions/{id}/live` route sends through it. A turn that has already ended answers false, and the caller
//! queues the message for the next turn instead.
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::Duration,
};

use tokio::sync::{mpsc::UnboundedSender, oneshot};
use uuid::Uuid;

/// The text, and where to say whether the running turn took it.
pub type LiveMessage = (String, oneshot::Sender<bool>);
pub type LiveSender = UnboundedSender<LiveMessage>;

static INPUTS: LazyLock<Mutex<HashMap<Uuid, LiveSender>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn register(execution_id: Uuid, tx: LiveSender) {
    let mut map = INPUTS.lock().unwrap();
    map.retain(|_, tx| !tx.is_closed());
    map.insert(execution_id, tx);
}

/// True when the running turn took the message.
pub async fn send(execution_id: Uuid, text: String) -> bool {
    let tx = INPUTS.lock().unwrap().get(&execution_id).cloned();
    let Some(tx) = tx else { return false };
    let (reply_tx, reply_rx) = oneshot::channel();
    if tx.send((text, reply_tx)).is_err() {
        INPUTS.lock().unwrap().remove(&execution_id);
        return false;
    }
    matches!(tokio::time::timeout(Duration::from_secs(10), reply_rx).await, Ok(Ok(true)))
}
