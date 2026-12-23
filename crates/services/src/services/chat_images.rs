//! Pictures the user removed from a chat.
//!
//! The list lives next to the chat's logs (`hidden-images.json`); the UI hides those pictures, and the
//! Claude Code transcripts the chat resumes from lose their pixels, so the model no longer sees them.
//! A transcript is only rewritten while no turn of the chat runs: a removal made during a turn is
//! applied when the next turn starts.

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

use db::models::provider::Provider;
use serde_json::Value;
use sqlx::SqlitePool;
use uuid::Uuid;

const LIST_FILE: &str = "hidden-images.json";

/// What the model reads where a removed picture was.
pub const REMOVED_TEXT: &str = "[picture removed from the chat by the user]";

fn list_path(session_id: Uuid) -> PathBuf {
    utils::execution_logs::process_logs_session_dir(session_id).join(LIST_FILE)
}

/// The pictures removed from this chat, as the UI named them.
pub fn hidden_images(session_id: Uuid) -> Vec<String> {
    std::fs::read(list_path(session_id))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Adds a picture to the chat's removed list and returns the new list.
pub fn add_hidden_image(session_id: Uuid, path: &str) -> std::io::Result<Vec<String>> {
    let path = path.trim();
    let mut list = hidden_images(session_id);
    if !list.iter().any(|p| norm(p) == norm(path)) {
        list.push(path.to_string());
    }
    let file = list_path(session_id);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&file, serde_json::to_vec(&list)?)?;
    Ok(list)
}

fn norm(p: &str) -> String {
    let s = p
        .trim()
        .trim_start_matches('<')
        .trim_end_matches('>')
        .trim()
        .replace('\\', "/")
        .to_lowercase();
    s.strip_prefix("./").map(str::to_string).unwrap_or(s)
}

/// The same picture: equal paths, or one is the other with leading folders (relative vs absolute).
pub fn same_picture(a: &str, b: &str) -> bool {
    let (a, b) = (norm(a), norm(b));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    a == b || a.ends_with(&format!("/{b}")) || b.ends_with(&format!("/{a}"))
}

fn is_hidden(path: &str, hidden: &[String]) -> bool {
    hidden.iter().any(|h| same_picture(path, h))
}

fn text_mentions(text: &str, hidden: &[String]) -> bool {
    let t = norm(text);
    hidden.iter().any(|h| {
        let h = norm(h);
        !h.is_empty() && t.contains(&h)
    })
}

/// `![label](path)` of a removed picture becomes [`REMOVED_TEXT`]; `None` when nothing changed.
fn cut_markdown(text: &str, hidden: &[String]) -> Option<String> {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let mut changed = false;
    while let Some(start) = rest.find("![") {
        let after = &rest[start + 2..];
        let link = after.find("](").and_then(|close| {
            let target = &after[close + 2..];
            target.find(')').map(|end| (close, &target[..end], end))
        });
        match link {
            Some((close, target, end)) if !after[..close].contains('\n') && is_hidden(target, hidden) => {
                out.push_str(&rest[..start]);
                out.push_str(REMOVED_TEXT);
                rest = &after[close + 2 + end + 1..];
                changed = true;
            }
            _ => {
                out.push_str(&rest[..start + 2]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    changed.then_some(out)
}

/// Any string in the tool's input (one level deep) that names a removed picture.
fn input_mentions(input: &Value, hidden: &[String]) -> bool {
    let hit = |v: &Value| v.as_str().is_some_and(|s| is_hidden(s, hidden));
    match input {
        Value::Object(map) => map.values().any(|v| match v {
            Value::Array(items) => items.iter().any(hit),
            other => hit(other),
        }),
        other => hit(other),
    }
}

/// Cuts removed pictures out of one transcript line. `reads` collects the ids of tool calls that
/// opened a removed picture (the call comes in an assistant line before its result).
fn scrub_line(line: &mut Value, hidden: &[String], reads: &mut HashSet<String>) -> bool {
    let typ = line.get("type").and_then(Value::as_str).unwrap_or_default().to_string();
    let Some(content) = line.pointer_mut("/message/content") else {
        return false;
    };
    let mut changed = false;
    let mut result_changed = false;
    match (typ.as_str(), content) {
        ("assistant", Value::Array(items)) => {
            for item in items.iter() {
                if item.get("type").and_then(Value::as_str) == Some("tool_use")
                    && item.get("input").is_some_and(|i| input_mentions(i, hidden))
                    && let Some(id) = item.get("id").and_then(Value::as_str)
                {
                    reads.insert(id.to_string());
                }
            }
        }
        ("user", Value::String(text)) => {
            if let Some(new) = cut_markdown(text, hidden) {
                *text = new;
                changed = true;
            }
        }
        ("user", Value::Array(items)) => {
            for item in items.iter_mut() {
                match item.get("type").and_then(Value::as_str) {
                    Some("text") => {
                        if let Some(Value::String(text)) = item.get_mut("text")
                            && let Some(new) = cut_markdown(text, hidden)
                        {
                            *text = new;
                            changed = true;
                        }
                    }
                    Some("tool_result") => {
                        let by_call = item
                            .get("tool_use_id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| reads.contains(id));
                        if let Some(Value::Array(blocks)) = item.get_mut("content") {
                            let named = by_call
                                || blocks.iter().any(|b| {
                                    b.get("type").and_then(Value::as_str) == Some("text")
                                        && b.get("text")
                                            .and_then(Value::as_str)
                                            .is_some_and(|t| text_mentions(t, hidden))
                                });
                            if !named {
                                continue;
                            }
                            for block in blocks.iter_mut() {
                                if block.get("type").and_then(Value::as_str) == Some("image") {
                                    *block = serde_json::json!({"type": "text", "text": REMOVED_TEXT});
                                    changed = true;
                                    result_changed = true;
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        _ => {}
    }
    // Claude Code keeps a second copy of a tool's output (the picture's base64 for Read).
    if result_changed && let Some(copy) = line.get_mut("toolUseResult") {
        *copy = Value::String(REMOVED_TEXT.to_string());
    }
    changed
}

/// Rewrites one transcript without the removed pictures. Returns how many lines changed.
fn scrub_transcript(path: &Path, hidden: &[String]) -> std::io::Result<usize> {
    let text = std::fs::read_to_string(path)?;
    let mut reads = HashSet::new();
    let mut changed = 0usize;
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let body = line.trim_end_matches(['\n', '\r']);
        let ending = &line[body.len()..];
        match serde_json::from_str::<Value>(body) {
            Ok(mut v) => {
                if scrub_line(&mut v, hidden, &mut reads) {
                    out.push_str(&serde_json::to_string(&v)?);
                    out.push_str(ending);
                    changed += 1;
                } else {
                    out.push_str(line);
                }
            }
            Err(_) => out.push_str(line),
        }
    }
    if changed > 0 {
        // Same line count, every rewritten line valid JSON: checked before the original is replaced.
        if out.lines().count() != text.lines().count() {
            return Err(std::io::Error::other("line count changed"));
        }
        let tmp = path.with_extension("jsonl.scrub-tmp");
        std::fs::write(&tmp, &out)?;
        std::fs::rename(&tmp, path)?;
    }
    Ok(changed)
}

fn expand_home(dir: &str) -> PathBuf {
    match dir.strip_prefix("~") {
        Some(rest) => dirs::home_dir()
            .unwrap_or_default()
            .join(rest.trim_start_matches(['/', '\\'])),
        None => PathBuf::from(dir),
    }
}

/// Every Claude Code transcript this chat resumed from.
async fn transcript_files(pool: &SqlitePool, session_id: Uuid) -> Vec<PathBuf> {
    let ids: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT cat.agent_session_id FROM coding_agent_turns cat
           JOIN execution_processes ep ON ep.id = cat.execution_process_id
          WHERE ep.session_id = ? AND cat.agent_session_id IS NOT NULL",
    )
    .bind(session_id)
    .fetch_all(pool)
    .await
    .unwrap_or_default();
    if ids.is_empty() {
        return Vec::new();
    }
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(providers) = Provider::list(pool).await {
        for p in providers {
            let dir = p.claude_config_dir();
            if !dir.is_empty() {
                roots.push(expand_home(dir));
            }
        }
    }
    if let Ok(dir) = std::env::var("CLAUDE_CONFIG_DIR")
        && !dir.is_empty()
    {
        roots.push(expand_home(&dir));
    }
    if let Some(home) = dirs::home_dir() {
        roots.push(home.join(".claude"));
    }
    let mut seen = HashSet::new();
    roots.retain(|r| seen.insert(r.to_string_lossy().to_lowercase()));

    let mut files = Vec::new();
    for root in roots {
        let Ok(projects) = std::fs::read_dir(root.join("projects")) else {
            continue;
        };
        for project in projects.flatten() {
            for id in &ids {
                let file = project.path().join(format!("{id}.jsonl"));
                if file.is_file() {
                    files.push(file);
                }
            }
        }
    }
    files
}

/// Cuts this chat's removed pictures out of its transcripts. Call only while no turn runs.
pub async fn scrub_session(pool: &SqlitePool, session_id: Uuid) -> usize {
    let hidden = hidden_images(session_id);
    if hidden.is_empty() {
        return 0;
    }
    let files = transcript_files(pool, session_id).await;
    let total = tokio::task::spawn_blocking(move || {
        let mut total = 0;
        for file in files {
            match scrub_transcript(&file, &hidden) {
                Ok(n) => {
                    if n > 0 {
                        tracing::info!("removed pictures from {} line(s) of {}", n, file.display());
                    }
                    total += n;
                }
                Err(e) => tracing::warn!("could not rewrite {}: {}", file.display(), e),
            }
        }
        total
    })
    .await
    .unwrap_or(0);
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_relative_and_absolute() {
        assert!(same_picture(".cdesktop-attachments/a_b.png", "C:\\w\\.cdesktop-attachments\\a_b.png"));
        assert!(same_picture("out/x.png", "S:/proj/out/x.png"));
        assert!(!same_picture("x.png", "S:/proj/out/xx.png"));
    }

    #[test]
    fn cuts_markdown_of_removed_only() {
        let hidden = vec![".cdesktop-attachments/a.png".to_string()];
        let text = "look ![a](.cdesktop-attachments/a.png) and ![b](.cdesktop-attachments/b.png)";
        let out = cut_markdown(text, &hidden).unwrap();
        assert_eq!(
            out,
            format!("look {REMOVED_TEXT} and ![b](.cdesktop-attachments/b.png)")
        );
        assert!(cut_markdown("no pictures", &hidden).is_none());
    }

    #[test]
    fn scrubs_read_result_and_its_copy() {
        let hidden = vec!["out/cat.png".to_string()];
        let mut reads = HashSet::new();
        let mut call: Value = serde_json::from_str(
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"Read","input":{"file_path":"S:\\w\\out\\cat.png"}}]}}"#,
        )
        .unwrap();
        assert!(!scrub_line(&mut call, &hidden, &mut reads));
        let mut result: Value = serde_json::from_str(
            r#"{"type":"user","uuid":"u1","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AAAA"}}]}]},"toolUseResult":{"type":"image","file":{"base64":"AAAA"}}}"#,
        )
        .unwrap();
        assert!(scrub_line(&mut result, &hidden, &mut reads));
        let s = serde_json::to_string(&result).unwrap();
        assert!(!s.contains("AAAA"));
        assert!(s.contains(REMOVED_TEXT));
        assert!(s.starts_with(r#"{"type":"user","uuid":"u1""#));
    }

    #[test]
    fn keeps_other_pictures() {
        let hidden = vec!["out/cat.png".to_string()];
        let mut reads = HashSet::new();
        let mut result: Value = serde_json::from_str(
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t9","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"BBBB"}}]}]}}"#,
        )
        .unwrap();
        assert!(!scrub_line(&mut result, &hidden, &mut reads));
    }
}
