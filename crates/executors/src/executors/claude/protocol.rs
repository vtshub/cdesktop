use std::sync::Arc;

use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout},
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;

use super::types::{CLIMessage, ControlRequestType, ControlResponseMessage, ControlResponseType};
use crate::{
    approvals::ExecutorApprovalError,
    executors::{
        ExecutorError,
        claude::{
            client::ClaudeAgentClient,
            types::{Message, PermissionMode, SDKControlRequest, SDKControlRequestType},
        },
    },
};

/// cdesktop: how long a turn started for a mid-turn message may stay silent before cdesktop gives up on it
const EXTRA_TURN_IDLE: std::time::Duration = std::time::Duration::from_secs(120);

/// Handles bidirectional control protocol communication
#[derive(Clone)]
pub struct ProtocolPeer {
    stdin: Arc<Mutex<ChildStdin>>,
    /// cdesktop: cancelled when the reader stops (the turn's result, EOF or an error)
    finished: CancellationToken,
    /// cdesktop: user messages sent mid-turn that Claude Code has not echoed back yet
    live: Arc<std::sync::Mutex<LiveState>>,
}

#[derive(Default)]
struct LiveState {
    pending: Vec<String>,
    closed: bool,
}

fn message_text(value: &serde_json::Value) -> String {
    match value.pointer("/message/content") {
        Some(serde_json::Value::String(s)) => s.clone(),
        Some(serde_json::Value::Array(items)) => items
            .iter()
            .filter_map(|i| i.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

impl ProtocolPeer {
    pub fn spawn(
        stdin: ChildStdin,
        stdout: ChildStdout,
        client: Arc<ClaudeAgentClient>,
        cancel: CancellationToken,
    ) -> Self {
        let peer = Self {
            stdin: Arc::new(Mutex::new(stdin)),
            finished: CancellationToken::new(),
            live: Arc::new(std::sync::Mutex::new(LiveState::default())),
        };

        let reader_peer = peer.clone();
        tokio::spawn(async move {
            if let Err(e) = reader_peer.read_loop(stdout, client, cancel).await {
                tracing::error!("Protocol reader loop error: {}", e);
            }
            reader_peer.finished.cancel();
        });

        peer
    }

    async fn read_loop(
        &self,
        stdout: ChildStdout,
        client: Arc<ClaudeAgentClient>,
        cancel: CancellationToken,
    ) -> Result<(), ExecutorError> {
        let mut reader = BufReader::new(stdout);
        let mut buffer = String::new();
        let mut interrupt_sent = false;
        // cdesktop: after a result that left a mid-turn message untaken, Claude Code runs one more turn for it
        let mut extra_turn_deadline: Option<tokio::time::Instant> = None;

        loop {
            buffer.clear();
            let deadline = extra_turn_deadline;
            tokio::select! {
                biased;
                _ = cancel.cancelled(), if !interrupt_sent => {
                    interrupt_sent = true;
                    tracing::info!("Cancellation received in read_loop, sending interrupt to Claude");
                    if let Err(e) = self.interrupt().await {
                        tracing::warn!("Failed to send interrupt to Claude: {e}");
                    }
                    // Continue the loop to read Claude's response (it should send a result)
                }
                _ = async move {
                    match deadline {
                        Some(d) => tokio::time::sleep_until(d).await,
                        None => std::future::pending::<()>().await,
                    }
                } => {
                    tracing::warn!("A mid-turn message got no turn of its own; ending the turn");
                    self.live.lock().unwrap().closed = true;
                    break;
                }
                line_result = reader.read_line(&mut buffer) => {
                    if extra_turn_deadline.is_some() {
                        // the extra turn is alive: keep waiting while it writes
                        extra_turn_deadline = Some(tokio::time::Instant::now() + EXTRA_TURN_IDLE);
                    }
                    match line_result {
                        Ok(0) => break, // EOF
                        Ok(_) => {
                            let line = buffer.trim();
                            if line.is_empty() {
                                continue;
                            }
                            client.log_message(line).await?;

                            // Parse and handle control messages
                            match serde_json::from_str::<CLIMessage>(line) {
                                Ok(CLIMessage::ControlRequest {
                                    request_id,
                                    request,
                                }) => {
                                    self.handle_control_request(&client, request_id, request)
                                        .await;
                                }
                                Ok(CLIMessage::Result(_)) => {
                                    // cdesktop: a message sent mid-turn that this turn did not take starts
                                    // one more turn in Claude Code; keep reading until it has been answered
                                    let mut live = self.live.lock().unwrap();
                                    if live.pending.is_empty() {
                                        live.closed = true;
                                        break;
                                    }
                                    extra_turn_deadline = Some(
                                        tokio::time::Instant::now() + EXTRA_TURN_IDLE,
                                    );
                                }
                                // (serde drops the "type" tag before Other sees the line: tell a user echo by its role)
                                Ok(CLIMessage::Other(value))
                                    if value.pointer("/message/role").and_then(|t| t.as_str()) == Some("user")
                                        && value.get("isReplay").and_then(|t| t.as_bool()) == Some(true) =>
                                {
                                    // Claude Code echoes a user message when it takes it into the conversation
                                    let text = message_text(&value);
                                    let mut live = self.live.lock().unwrap();
                                    if let Some(i) = live.pending.iter().position(|p| *p == text) {
                                        live.pending.remove(i);
                                    }
                                }
                                _ => {}
                            }
                        }
                        Err(e) => {
                            tracing::error!("Error reading stdout: {}", e);
                            break;
                        }
                    }
                }
            }
        }
        Ok(())
    }

    async fn handle_control_request(
        &self,
        client: &Arc<ClaudeAgentClient>,
        request_id: String,
        request: ControlRequestType,
    ) {
        match request {
            ControlRequestType::CanUseTool {
                tool_name,
                input,
                permission_suggestions,
                blocked_paths: _,
                tool_use_id,
            } => {
                match client
                    .on_can_use_tool(tool_name, input, permission_suggestions, tool_use_id)
                    .await
                {
                    Ok(result) => {
                        if let Err(e) = self
                            .send_hook_response(request_id, serde_json::to_value(result).unwrap())
                            .await
                        {
                            tracing::error!("Failed to send permission result: {e}");
                        }
                    }
                    Err(ExecutorError::ExecutorApprovalError(ExecutorApprovalError::Cancelled)) => {
                    }
                    Err(e) => {
                        tracing::error!("Error in on_can_use_tool: {e}");
                        if let Err(e2) = self.send_error(request_id, e.to_string()).await {
                            tracing::error!("Failed to send error response: {e2}");
                        }
                    }
                }
            }
            ControlRequestType::HookCallback {
                callback_id,
                input,
                tool_use_id,
            } => {
                match client
                    .on_hook_callback(callback_id, input, tool_use_id)
                    .await
                {
                    Ok(hook_output) => {
                        if let Err(e) = self.send_hook_response(request_id, hook_output).await {
                            tracing::error!("Failed to send hook callback result: {e}");
                        }
                    }
                    Err(e) => {
                        tracing::error!("Error in on_hook_callback: {e}");
                        if let Err(e2) = self.send_error(request_id, e.to_string()).await {
                            tracing::error!("Failed to send error response: {e2}");
                        }
                    }
                }
            }
        }
    }

    pub async fn send_hook_response(
        &self,
        request_id: String,
        hook_output: serde_json::Value,
    ) -> Result<(), ExecutorError> {
        self.send_json(&ControlResponseMessage::new(ControlResponseType::Success {
            request_id,
            response: Some(hook_output),
        }))
        .await
    }

    /// Send error response to CLI
    async fn send_error(&self, request_id: String, error: String) -> Result<(), ExecutorError> {
        self.send_json(&ControlResponseMessage::new(ControlResponseType::Error {
            request_id,
            error: Some(error),
        }))
        .await
    }

    async fn send_json<T: serde::Serialize>(&self, message: &T) -> Result<(), ExecutorError> {
        let json = serde_json::to_string(message)?;
        let mut stdin = self.stdin.lock().await;
        stdin.write_all(json.as_bytes()).await?;
        stdin.write_all(b"\n").await?;
        stdin.flush().await?;
        Ok(())
    }

    /// cdesktop: cancelled once the turn has ended; no user message can join it after that
    pub fn finished(&self) -> CancellationToken {
        self.finished.clone()
    }

    /// cdesktop: send a user message into the running turn. False when the turn has already ended.
    pub async fn inject_user_message(&self, content: String) -> bool {
        {
            let mut live = self.live.lock().unwrap();
            if live.closed || self.finished.is_cancelled() {
                return false;
            }
            live.pending.push(content.clone());
        }
        if self.send_user_message(content.clone()).await.is_err() {
            let mut live = self.live.lock().unwrap();
            if let Some(i) = live.pending.iter().position(|p| *p == content) {
                live.pending.remove(i);
            }
            return false;
        }
        true
    }

    pub async fn send_user_message(&self, content: String) -> Result<(), ExecutorError> {
        let message = Message::new_user(content);
        self.send_json(&message).await
    }

    pub async fn initialize(&self, hooks: Option<serde_json::Value>) -> Result<(), ExecutorError> {
        self.send_json(&SDKControlRequest::new(SDKControlRequestType::Initialize {
            hooks,
        }))
        .await
    }
    pub async fn interrupt(&self) -> Result<(), ExecutorError> {
        self.send_json(&SDKControlRequest::new(SDKControlRequestType::Interrupt {}))
            .await
    }

    pub async fn set_permission_mode(&self, mode: PermissionMode) -> Result<(), ExecutorError> {
        self.send_json(&SDKControlRequest::new(
            SDKControlRequestType::SetPermissionMode { mode },
        ))
        .await
    }
}
