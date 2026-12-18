use crate::workspace::Root;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU32, Ordering},
    },
};

mod registry;
mod saving;
#[cfg(test)]
mod tests;

pub(crate) use saving::save_with_receipt;
use saving::*;

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SaveError {
    Conflict {
        missing: bool,
    },
    /// The file is already open in another document.
    AlreadyOpen {
        document: u32,
        message: String,
    },
    Io {
        message: String,
    },
}
impl From<io::Error> for SaveError {
    fn from(error: io::Error) -> Self {
        Self::Io {
            message: error.to_string(),
        }
    }
}
fn failure(message: &str) -> SaveError {
    SaveError::Io {
        message: message.into(),
    }
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SaveMode {
    /// Save the open document; the disk must still match what was opened or saved.
    Save,
    /// The native Save dialog already confirmed replacing the destination.
    Replace,
    /// The user approved the disk version reported by the last conflict.
    Overwrite,
}

pub type DocumentId = u32;
pub(crate) type Version = (PathBuf, Option<Vec<u8>>);

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiskChange {
    document: DocumentId,
    changed: bool,
    missing: bool,
    error: Option<String>,
}

// What Rust knows about one open document (one tab).
#[derive(Default)]
struct Slots {
    /// Read by Open but not yet shown; opening can still be cancelled.
    opening: Option<Version>,
    /// The file's bytes when this document last opened or saved it.
    baseline: Option<Version>,
    /// Where the baseline's file really is, to find it under another path.
    file: Option<PathBuf>,
    /// The disk version the user approved overwriting after a conflict.
    approved: Option<Version>,
}

// The exact disk bytes stay here, not in the webview, so saving a large
// document never sends a copy of the original file over IPC.
#[derive(Default)]
pub struct Documents {
    granted: Arc<Mutex<HashSet<PathBuf>>>,
    /// The open folder; files inside it need no individual grant.
    root: Mutex<Option<Root>>,
    next: AtomicU32,
    open: Mutex<HashMap<DocumentId, Slots>>,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, SaveError> + Send + 'static,
) -> Result<T, SaveError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| failure(&error.to_string()))?
}

#[tauri::command]
pub fn new_document(documents: tauri::State<'_, Documents>) -> DocumentId {
    documents.create()
}

#[tauri::command]
pub fn close_document(documents: tauri::State<'_, Documents>, document: DocumentId) {
    documents.close(document);
}

#[tauri::command]
pub async fn open_document(
    app: tauri::AppHandle,
    document: DocumentId,
    path: PathBuf,
    allow_missing: Option<bool>,
) -> Result<tauri::ipc::Response, SaveError> {
    use tauri::Manager;
    blocking(move || {
        let bytes =
            app.state::<Documents>()
                .open_with(document, &path, allow_missing.unwrap_or(false))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

#[tauri::command]
pub fn keep_document(
    documents: tauri::State<'_, Documents>,
    document: DocumentId,
    path: PathBuf,
) -> Result<(), SaveError> {
    documents.keep(document, &path)
}

#[tauri::command]
pub async fn save_document(
    app: tauri::AppHandle,
    document: DocumentId,
    path: PathBuf,
    contents: String,
    mode: SaveMode,
) -> Result<(), SaveError> {
    use tauri::Manager;
    blocking(move || {
        app.state::<Documents>()
            .save(document, &path, contents.as_bytes(), mode)
    })
    .await
}
