//! Reviewed multi-file rename operations. The native side owns snapshots,
//! permissions, destination resolution, preflight checks and durable progress.
use crate::{
    backlinks,
    documents::{self, DocumentId, Documents, SaveError},
    notes,
    recovery::{self, Checkpoint, Session},
    workspace::{self, EXTENSIONS, Root},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::Manager;

mod apply;
mod files;
#[cfg(test)]
mod interruption_tests;
mod journal;
mod plan;
mod spans;
#[cfg(test)]
mod tests;

use apply::*;
use files::*;
use journal::*;
pub(crate) use journal::{reconcile, recovery_seed};
use plan::*;
use spans::*;
const FILE_LIMIT: usize = 4 * 1024 * 1024;
const TOTAL_LIMIT: usize = 16 * 1024 * 1024;
static NEXT: AtomicU64 = AtomicU64::new(1);
#[derive(Default)]
pub struct Renames(Mutex<Option<Plan>>);
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Edit {
    pub from: usize,
    pub to: usize,
    pub before: String,
    pub insert: String,
    pub line: usize,
    pub context: String,
    pub after_context: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
struct RawEdit {
    from: usize,
    to: usize,
    before: String,
    insert: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Source {
    key: usize,
    path: PathBuf,
    identity: Option<String>,
    disk: Option<String>,
    text: String,
    document: Option<DocumentId>,
    edits: Vec<RawEdit>,
    after: String,
}
#[derive(Clone)]
struct Plan {
    token: String,
    root: Root,
    from: PathBuf,
    target: PathBuf,
    to: PathBuf,
    old_real: PathBuf,
    target_identity: String,
    sources: Vec<Source>,
    paths: BTreeSet<PathBuf>,
    named: Vec<(DocumentId, PathBuf)>,
    checkpoint: Checkpoint,
    issues: Vec<String>,
    finalized: bool,
    retry: bool,
    prior_links: BTreeMap<PathBuf, Vec<(String, bool)>>,
}
#[derive(Serialize)]
pub struct ParseSource {
    key: usize,
    text: String,
}
#[derive(Serialize)]
pub struct Scan {
    token: String,
    sources: Vec<ParseSource>,
}
#[derive(Deserialize)]
pub struct Span {
    from: usize,
    to: usize,
    wiki: bool,
    reference: bool,
}
#[derive(Deserialize)]
pub struct Candidates {
    key: usize,
    spans: Vec<Span>,
}
#[derive(Serialize)]
pub struct PreviewFile {
    path: String,
    label: String,
    editor: bool,
    edits: Vec<Edit>,
}
#[derive(Serialize)]
pub struct Preview {
    token: String,
    from: String,
    to: String,
    files: Vec<PreviewFile>,
    issues: Vec<String>,
    retry: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Step {
    path: PathBuf,
    before: String,
    after: String,
    identity: String,
    replacement: Option<String>,
    done: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Journal {
    version: u32,
    token: String,
    root_given: PathBuf,
    root_real: PathBuf,
    from: PathBuf,
    to: PathBuf,
    target_identity: String,
    before: Session,
    after: Session,
    steps: Vec<Step>,
    renamed: bool,
    error: Option<String>,
    #[serde(default)]
    named: Vec<(DocumentId, PathBuf)>,
}
#[derive(Serialize)]
pub struct OpenPatch {
    pub document: DocumentId,
    pub edits: Vec<Edit>,
}
#[derive(Serialize)]
pub struct Outcome {
    pub token: String,
    pub renamed: Option<workspace::Renamed>,
    pub patches: Vec<OpenPatch>,
    pub written: usize,
    pub pending: usize,
    pub error: Option<String>,
    pub rename_done: bool,
    pub written_files: Vec<String>,
    pub pending_files: Vec<String>,
    pub editor_files: Vec<String>,
}
#[derive(Serialize)]
pub struct Pending {
    token: String,
    from: String,
    to: String,
    written: usize,
    pending: usize,
    error: Option<String>,
    rename_done: bool,
    documents: Vec<(DocumentId, String)>,
}

// Independently verify worker spans against the native Markdown tree. Link
// ranges are inclusive in comrak and use UTF-8 columns; worker offsets use
// UTF-16. Reference destinations live in definitions, not link usage nodes.
type LinkRange = (usize, usize, String, bool, bool);
type ByteRange = (usize, usize);
type DestinationGuards = (Vec<LinkRange>, Vec<ByteRange>);

#[tauri::command]
pub async fn prepare_note_rename(
    app: tauri::AppHandle,
    path: PathBuf,
    name: String,
    checkpoint: Checkpoint,
) -> Result<Scan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if load(&journal_path(&app)?)?.is_some() {
            return Err("Review or acknowledge the previous rename operation first.".into());
        }
        let plan = prepare(&app.state::<Documents>(), &path, &name, checkpoint, None)?;
        let scan = Scan {
            token: plan.token.clone(),
            sources: plan
                .sources
                .iter()
                .map(|s| ParseSource {
                    key: s.key,
                    text: s.text.clone(),
                })
                .collect(),
        };
        *app.state::<Renames>().0.lock().unwrap() = Some(plan);
        Ok(scan)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn preview_note_rename(
    app: tauri::AppHandle,
    token: String,
    candidates: Vec<Candidates>,
) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let manager = app.state::<Renames>();
        let mut state = manager.0.lock().unwrap();
        let plan = state
            .as_mut()
            .filter(|p| p.token == token)
            .ok_or("The rename preview expired.")?;
        finalize(plan, &app.state::<Documents>(), candidates)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn begin_note_rename(
    app: tauri::AppHandle,
    token: String,
    checkpoint: Checkpoint,
    update: bool,
) -> Result<Outcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let recovery = app.state::<recovery::Recovery>();
        let ready = recovery.ready.lock().unwrap();
        if !*ready {
            return Err("Recovery must be available before a multi-file rename.".into());
        }
        let manager = app.state::<Renames>();
        let state = manager.0.lock().unwrap();
        let plan = state
            .as_ref()
            .filter(|p| p.token == token)
            .ok_or("The rename preview expired.")?;
        begin(
            plan,
            &app.state::<Documents>(),
            checkpoint,
            update,
            &journal_path(&app)?,
            &recovery::session_path(&app)?,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn step_note_rename(app: tauri::AppHandle, token: String) -> Result<Outcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        step(&app.state::<Documents>(), &journal_path(&app)?, &token)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn pending_note_rename(app: tauri::AppHandle) -> Result<Option<Pending>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Ok(load(&journal_path(&app)?)?.map(|j| {
            let renamed = j.renamed || verified_new(&j);
            Pending {
                token: j.token,
                from: j.from.to_string_lossy().into_owned(),
                to: j.to.to_string_lossy().into_owned(),
                written: j.steps.iter().filter(|s| s.done).count(),
                pending: j.steps.iter().filter(|s| !s.done).count(),
                error: j.error,
                rename_done: renamed,
                documents: app
                    .state::<Documents>()
                    .named_documents()
                    .into_iter()
                    .map(|(id, path)| (id, path.to_string_lossy().into_owned()))
                    .collect(),
            }
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn acknowledge_note_rename(app: tauri::AppHandle, token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = journal_path(&app)?;
        let journal = load(&path)?.ok_or("No rename record is pending.")?;
        if journal.token != token {
            return Err("The rename record changed.".into());
        }
        fs::remove_file(path).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn retry_note_rename(
    app: tauri::AppHandle,
    token: String,
    checkpoint: Checkpoint,
) -> Result<Scan, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let old = load(&journal_path(&app)?)?.filter(|j| j.token == token).ok_or("The rename record changed.")?;
        let documents = app.state::<Documents>(); let root = documents.root().ok_or("Reopen the operation's workspace first.")?;
        if root.link_base() != old.root_given || root.watch_path() != old.root_real { return Err("Reopen the operation's workspace before reviewing remaining updates.".into()); }
        let renamed = verified_new(&old);
        let path = if renamed { &old.to } else if identity(&old.from).ok().as_ref() == Some(&old.target_identity) { &old.from } else { return Err("The renamed note's identity cannot be verified. Keep recovery drafts and resolve the files manually.".into()); };
        let plan = prepare(&documents, path, old.to.file_name().and_then(|s| s.to_str()).ok_or("Invalid destination.")?, checkpoint, renamed.then_some(&old))?;
        let scan = Scan { token: plan.token.clone(), sources: plan.sources.iter().map(|s| ParseSource { key: s.key, text: s.text.clone() }).collect() };
        *app.state::<Renames>().0.lock().unwrap() = Some(plan); Ok(scan)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn stop_note_rename(
    app: tauri::AppHandle,
    token: String,
    reason: String,
) -> Result<Outcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = journal_path(&app)?;
        let mut journal = load(&path)?.ok_or("No rename operation is pending.")?;
        if journal.token != token {
            return Err("The rename operation changed.".into());
        }
        journal.error = Some(reason.chars().take(500).collect());
        store(&path, &journal)?;
        Ok(outcome(&journal, None, vec![]))
    })
    .await
    .map_err(|e| e.to_string())?
}
