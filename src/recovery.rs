//! Private, atomic recovery checkpoints. No command accepts a recovery path or
//! a document baseline from the webview: those come from native document slots.
use crate::documents::{DocumentId, Documents, SaveError, Version};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;

const VERSION: u32 = 1;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const MAX_TABS: usize = 512;

#[derive(Default)]
pub struct Recovery {
    // Serializes restore/checkpoint I/O and prevents writes before a successful
    // read. A corrupt checkpoint must not be silently replaced on startup.
    pub(crate) ready: Mutex<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CheckpointTab {
    pub(crate) document: DocumentId,
    pub(crate) contents: String,
    pub(crate) dirty: bool,
    pub(crate) anchor: usize,
    pub(crate) head: usize,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Checkpoint {
    pub(crate) tabs: Vec<CheckpointTab>,
    pub(crate) active: usize,
    pub(crate) closed: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct StoredTab {
    pub(crate) original: Option<Version>,
    pub(crate) contents: String,
    pub(crate) dirty: bool,
    pub(crate) anchor: usize,
    pub(crate) head: usize,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum WireBytes {
    Same(bool),
    Base64(String),
    Legacy(Vec<u8>),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct WireStoredTab {
    original: Option<(PathBuf, Option<WireBytes>)>,
    contents: String,
    dirty: bool,
    anchor: usize,
    head: usize,
}

impl Serialize for StoredTab {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let original = self.original.as_ref().map(|(path, bytes)| {
            let encoded = bytes.as_ref().map(|bytes| {
                if !self.dirty
                    && !self.contents.is_empty()
                    && bytes.as_slice() == self.contents.as_bytes()
                {
                    WireBytes::Same(true)
                } else {
                    WireBytes::Base64(STANDARD.encode(bytes))
                }
            });
            (path.clone(), encoded)
        });
        WireStoredTab {
            original,
            contents: self.contents.clone(),
            dirty: self.dirty,
            anchor: self.anchor,
            head: self.head,
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for StoredTab {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let wire = WireStoredTab::deserialize(deserializer)?;
        let original = match wire.original {
            Some((path, Some(WireBytes::Same(true)))) => {
                Some((path, Some(wire.contents.as_bytes().to_vec())))
            }
            Some((_, Some(WireBytes::Same(false)))) => {
                return Err(de::Error::custom("invalid recovery byte marker"));
            }
            Some((path, Some(WireBytes::Base64(encoded)))) => {
                let bytes = STANDARD.decode(encoded).map_err(de::Error::custom)?;
                Some((path, Some(bytes)))
            }
            Some((path, Some(WireBytes::Legacy(bytes)))) => Some((path, Some(bytes))),
            Some((path, None)) => Some((path, None)),
            None => None,
        };
        Ok(Self {
            original,
            contents: wire.contents,
            dirty: wire.dirty,
            anchor: wire.anchor,
            head: wire.head,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Session {
    pub(crate) version: u32,
    pub(crate) tabs: Vec<StoredTab>,
    pub(crate) active: usize,
    pub(crate) closed: bool,
}

#[derive(Serialize)]
pub struct RestoredTab {
    document: DocumentId,
    path: Option<String>,
    contents: String,
    dirty: bool,
    anchor: usize,
    head: usize,
}

#[derive(Default, Serialize)]
pub struct RestoredSession {
    tabs: Vec<RestoredTab>,
    active: usize,
    interrupted: bool,
    warnings: Vec<String>,
}

fn message(error: SaveError) -> String {
    match error {
        SaveError::Io { message } | SaveError::AlreadyOpen { message, .. } => message,
        SaveError::Conflict { .. } => "The file changed while restoring it.".into(),
    }
}

pub(crate) fn session_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|dir| dir.join("recovery/session.json"))
        .map_err(|error| error.to_string())
}

pub(crate) fn validate(session: &Session) -> Result<(), String> {
    if session.version != VERSION {
        return Err("This recovery file was written by an unsupported Textgate version.".into());
    }
    if session.tabs.len() > MAX_TABS
        || (!session.tabs.is_empty() && session.active >= session.tabs.len())
    {
        return Err("The recovery file has an invalid tab list.".into());
    }
    if session.tabs.iter().any(|tab| {
        tab.original
            .as_ref()
            .is_some_and(|(path, _)| !path.is_absolute() || path.to_str().is_none())
    }) {
        return Err("The recovery file contains an invalid document path.".into());
    }
    Ok(())
}

fn load(path: &Path) -> Result<Option<Session>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Recovery data exceeds the 64 MiB checkpoint limit.".into());
    }
    let session = serde_json::from_slice(&bytes)
        .map_err(|error| format!("Recovery data could not be read: {error}"))?;
    validate(&session)?;
    Ok(Some(session))
}

pub(crate) fn store(path: &Path, session: &Session) -> Result<(), String> {
    store_with(path, session, |file, bytes| file.write_all(bytes))
}

fn store_with(
    path: &Path,
    session: &Session,
    write: impl FnOnce(&mut fs::File, &[u8]) -> io::Result<()>,
) -> Result<(), String> {
    validate(session)?;
    let bytes = serde_json::to_vec(session).map_err(|error| error.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("Recovery data exceeds the 64 MiB checkpoint limit. Save your documents to keep their latest edits.".into());
    }
    let directory = path.parent().ok_or("No recovery directory is available.")?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(directory)
        .map_err(|error| error.to_string())?;
    let mut file = tempfile::Builder::new()
        .prefix(".session-")
        .tempfile_in(directory)
        .map_err(|error| error.to_string())?;
    write(file.as_file_mut(), &bytes).map_err(|error| error.to_string())?;
    file.as_file()
        .sync_all()
        .map_err(|error| error.to_string())?;
    file.persist(path)
        .map_err(|error| error.error.to_string())?;
    #[cfg(unix)]
    if let Ok(directory) = fs::File::open(directory) {
        let _ = directory.sync_all();
    }
    Ok(())
}

pub(crate) fn capture(documents: &Documents, checkpoint: Checkpoint) -> Result<Session, String> {
    if checkpoint.tabs.len() > MAX_TABS
        || (!checkpoint.tabs.is_empty() && checkpoint.active >= checkpoint.tabs.len())
    {
        return Err("Recovery supports at most 512 tabs and requires a valid active tab.".into());
    }
    let ids: Vec<_> = checkpoint.tabs.iter().map(|tab| tab.document).collect();
    let originals = documents.recovery_baselines(&ids).map_err(message)?;
    let mut tabs = Vec::new();
    let mut active = 0;
    for (index, (tab, original)) in checkpoint.tabs.into_iter().zip(originals).enumerate() {
        // A deliberate normal quit discards unnamed drafts. Named tabs retain
        // only a path and whether the file had existed, never draft text.
        if checkpoint.closed && original.is_none() {
            continue;
        }
        if index == checkpoint.active {
            active = tabs.len();
        }
        let original = if checkpoint.closed {
            original.map(|(path, bytes)| (path, bytes.map(|_| Vec::new())))
        } else {
            original
        };
        tabs.push(StoredTab {
            original,
            contents: if checkpoint.closed {
                String::new()
            } else {
                tab.contents
            },
            dirty: !checkpoint.closed && tab.dirty,
            anchor: tab.anchor,
            head: tab.head,
        });
    }
    Ok(Session {
        version: VERSION,
        tabs,
        active,
        closed: checkpoint.closed,
    })
}

fn restore(documents: &Documents, session: Session) -> Result<RestoredSession, String> {
    validate(&session)?;
    let mut restored = RestoredSession {
        interrupted: !session.closed,
        ..Default::default()
    };
    let outcome = (|| -> Result<(), String> {
        for (index, tab) in session.tabs.into_iter().enumerate() {
            let mut dirty = !session.closed && tab.dirty;
            let result = documents.restore_recovery(tab.original.clone(), &tab.contents, dirty);
            let (mut document, mut path, bytes) = match result {
                Ok(open) => open,
                Err(SaveError::AlreadyOpen { .. }) if dirty => {
                    restored.warnings.push("A duplicate recovered file was opened as Untitled to preserve its unsaved text.".into());
                    documents
                        .restore_recovery(None, &tab.contents, true)
                        .map_err(message)?
                }
                Err(SaveError::AlreadyOpen { .. }) => {
                    restored
                        .warnings
                        .push("A duplicate saved tab was skipped during recovery.".into());
                    continue;
                }
                Err(error) if !dirty => {
                    let path = tab
                        .original
                        .as_ref()
                        .map(|(path, _)| path.display().to_string())
                        .unwrap_or_else(|| "Untitled".into());
                    restored
                        .warnings
                        .push(format!("Could not reopen {path}: {}", message(error)));
                    if session.closed {
                        continue;
                    }
                    // If a clean file disappeared just before a crash (including
                    // during Trash), its cached text is still recoverable.
                    dirty = true;
                    documents
                        .restore_recovery(tab.original.clone(), &tab.contents, true)
                        .map_err(message)?
                }
                Err(error) => return Err(message(error)),
            };
            let contents = match String::from_utf8(bytes) {
                Ok(contents) => contents,
                Err(_) => {
                    documents.close(document);
                    let display = path
                        .as_ref()
                        .map(|p| p.display().to_string())
                        .unwrap_or_else(|| "A saved document".into());
                    restored.warnings.push(format!(
                        "{display} could not be reopened because it is not valid UTF-8."
                    ));
                    if session.closed {
                        continue;
                    }
                    dirty = true;
                    let recovered = documents
                        .restore_recovery(tab.original.clone(), &tab.contents, true)
                        .map_err(message)?;
                    document = recovered.0;
                    path = recovered.1;
                    tab.contents.clone()
                }
            };
            if index == session.active {
                restored.active = restored.tabs.len();
            }
            restored.tabs.push(RestoredTab {
                document,
                path: path.map(|path| path.to_string_lossy().into_owned()),
                contents,
                dirty,
                anchor: tab.anchor,
                head: tab.head,
            });
        }
        Ok(())
    })();
    if let Err(error) = outcome {
        for tab in restored.tabs {
            documents.close(tab.document);
        }
        return Err(error);
    }
    Ok(restored)
}

#[tauri::command]
pub async fn restore_session(app: tauri::AppHandle) -> Result<RestoredSession, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let recovery = app.state::<Recovery>();
        let mut ready = recovery.ready.lock().unwrap();
        if *ready {
            return Ok(RestoredSession::default());
        }
        let result = match load(&session_path(&app)?)? {
            Some(session) => {
                let (session, warnings) = crate::rename_links::reconcile(&app, session);
                let mut restored = restore(&app.state::<Documents>(), session)?;
                restored.warnings.extend(warnings);
                restored
            }
            None => match crate::rename_links::recovery_seed(&app) {
                Ok(Some(session)) => {
                    let (session, warnings) = crate::rename_links::reconcile(&app, session);
                    let mut restored = restore(&app.state::<Documents>(), session)?;
                    restored.warnings.extend(warnings);
                    restored
                }
                Ok(None) => RestoredSession::default(),
                Err(error) => RestoredSession {
                    warnings: vec![error],
                    ..Default::default()
                },
            },
        };
        *ready = true;
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn checkpoint_session(
    app: tauri::AppHandle,
    checkpoint: Checkpoint,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let recovery = app.state::<Recovery>();
        let ready = recovery.ready.lock().unwrap();
        if !*ready {
            return Err(
                "The previous recovery data has not been restored; it was left untouched.".into(),
            );
        }
        let session = capture(&app.state::<Documents>(), checkpoint)?;
        store(&session_path(&app)?, &session)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests;
