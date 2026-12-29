//! Link clicks reuse existing grants; document content cannot grant paths.
use crate::documents::{DocumentId, Documents};
use crate::workspace::Root;
use std::path::{Path, PathBuf};
use tauri::Manager;

pub(crate) enum ResolveError {
    Missing(String),
    Other(String),
}

impl ResolveError {
    pub(crate) fn into_message(self) -> String {
        match self {
            Self::Missing(message) | Self::Other(message) => message,
        }
    }
}

pub(crate) fn resolve(
    documents: &Documents,
    document: Option<DocumentId>,
    link: &str,
    wiki: bool,
) -> Result<PathBuf, String> {
    resolve_checked(documents, document, link, wiki).map_err(ResolveError::into_message)
}

pub(crate) fn resolve_checked(
    documents: &Documents,
    document: Option<DocumentId>,
    link: &str,
    wiki: bool,
) -> Result<PathBuf, ResolveError> {
    if link.is_empty()
        || link.len() > 4096
        || link.contains(['\\', ':', '\0'])
        || Path::new(link).is_absolute()
    {
        return Err(ResolveError::Other("Use a relative file path.".into()));
    }
    let root = documents.root();
    let original = match document {
        Some(id) => documents
            .document_path(id)
            .map_err(|_| ResolveError::Other("The source tab is no longer open.".into()))?,
        None => None,
    };
    // ID links always require workspace-wide uniqueness, even if a filename
    // beside the source happens to match. Explicit paths/extensions opt out.
    if wiki && let Some(id) = crate::notes::link_id(link) {
        let root = root.as_ref().ok_or_else(|| {
            ResolveError::Other("Open a folder before following note ID links.".into())
        })?;
        return match crate::notes::find_id(root, id) {
            Ok(mut found) => match found.len() {
                0 => Err(ResolveError::Missing(format!(
                    "No note with ID {id} was found. No file was created."
                ))),
                1 => Ok(found.remove(0)),
                _ => {
                    let names: Vec<_> = found
                        .iter()
                        .filter_map(|path| path.strip_prefix(root.watch_path()).ok())
                        .map(|path| path.to_string_lossy().into_owned())
                        .collect();
                    Err(ResolveError::Other(format!(
                        "{} notes share the ID {id}: {}. Rename one so each ID is unique.",
                        found.len(),
                        names.join(", ")
                    )))
                }
            },
            Err(error) => Err(ResolveError::Other(error.to_string())),
        };
    }
    let candidates = candidates(
        root.as_ref(),
        original.as_deref(),
        link,
        wiki,
        &["md", "markdown", "txt"],
    )
    .map_err(ResolveError::Other)?;
    resolve_candidates(documents, root.as_ref(), candidates).map_err(|error| match error {
        LookupError::Blocked => ResolveError::Other(
            "This file is outside the open folder. Choose its folder with Open Folder first."
                .into(),
        ),
        LookupError::Missing => {
            ResolveError::Missing("Linked file not found. No file was created.".into())
        }
        LookupError::Unavailable(message) => {
            ResolveError::Other(format!("Linked file could not be checked: {message}"))
        }
    })
}

pub(crate) fn resolve_scoped_file(
    documents: &Documents,
    document: Option<DocumentId>,
    link: &str,
    wiki: bool,
    extensions: &[&str],
) -> Result<PathBuf, String> {
    if link.is_empty()
        || link.len() > 4096
        || link.contains(['\\', ':', '\0'])
        || Path::new(link).is_absolute()
    {
        return Err("Use a relative file path.".into());
    }
    let root = documents.root();
    let original = match document {
        Some(id) => documents
            .document_path(id)
            .map_err(|_| "The source tab is no longer open.")?,
        None => None,
    };
    // ID links always require workspace-wide uniqueness, even if a filename
    // beside the source happens to match. Explicit paths/extensions opt out.
    if wiki && let Some(id) = crate::notes::link_id(link) {
        let root = root
            .as_ref()
            .ok_or("Open a folder before following note ID links.")?;
        return crate::notes::resolve_id(root, id);
    }
    let candidates = candidates(root.as_ref(), original.as_deref(), link, wiki, extensions)?;
    resolve_candidates(documents, root.as_ref(), candidates).map_err(|error| match error {
        LookupError::Blocked => {
            "This file is outside the open folder. Choose its folder with Open Folder first.".into()
        }
        LookupError::Missing => "Linked file not found. No file was created.".into(),
        LookupError::Unavailable(message) => format!("Linked file could not be checked: {message}"),
    })
}

pub(crate) enum LookupError {
    Missing,
    Blocked,
    Unavailable(String),
}
// Both navigation and link health use this resolution boundary. A failed read
// or scope check must not be presented as proof that a target is missing.
pub(crate) fn resolve_candidates(
    documents: &Documents,
    root: Option<&Root>,
    candidates: Vec<PathBuf>,
) -> Result<PathBuf, LookupError> {
    let mut denied = false;
    let mut unavailable = None;
    for candidate in candidates {
        let real = match std::fs::canonicalize(&candidate) {
            Ok(real) => real,
            Err(error) => {
                if error.kind() != std::io::ErrorKind::NotFound {
                    unavailable = Some(error.to_string());
                }
                continue;
            }
        };
        let real_allowed = root.is_some_and(|root| root.contains(&real)) || documents.chosen(&real);
        let granted = if real_allowed {
            None
        } else {
            documents.granted_path_for(&real)
        };
        if !real_allowed && granted.is_none() {
            denied = true;
            continue;
        }
        match std::fs::metadata(&real) {
            Ok(metadata) if metadata.is_file() => return Ok(granted.unwrap_or(real)),
            Ok(_) => {}
            Err(error) => {
                unavailable = Some(error.to_string());
            }
        }
    }
    Err(if let Some(error) = unavailable {
        LookupError::Unavailable(error)
    } else if denied {
        LookupError::Blocked
    } else {
        LookupError::Missing
    })
}

// Shared by navigation and the workspace index: the same extension and
// current-folder/root fallback rules must apply to both.
pub(crate) fn candidates(
    root: Option<&Root>,
    original: Option<&Path>,
    link: &str,
    wiki: bool,
    extensions: &[&str],
) -> Result<Vec<PathBuf>, String> {
    if link.is_empty()
        || link.len() > 4096
        || link.contains(['\\', ':', '\0'])
        || Path::new(link).is_absolute()
    {
        return Err("Use a relative file path.".into());
    }
    let base = original
        .as_ref()
        .and_then(|path| path.parent())
        .or_else(|| root.map(|root| root.link_base()));
    let Some(base) = base else {
        return Err("Save this note or use Open Folder before following relative links.".into());
    };
    let mut relative = PathBuf::from(link);
    let supported_extension = |path: &Path| {
        path.extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                extensions
                    .iter()
                    .any(|allowed| extension.eq_ignore_ascii_case(allowed))
            })
    };
    if wiki && !supported_extension(&relative) {
        let mut name = relative.into_os_string();
        name.push(".md");
        relative = PathBuf::from(name);
    }
    if !supported_extension(&relative) {
        return Err(format!(
            "Supported file extensions: {}.",
            extensions.join(", ")
        ));
    }
    let mut candidates = vec![base.join(&relative)];
    if wiki && let Some(root) = root {
        candidates.push(root.link_base().join(&relative));
    }
    Ok(candidates)
}

#[tauri::command]
pub async fn resolve_note_link(
    app: tauri::AppHandle,
    document: Option<DocumentId>,
    link: String,
    wiki: bool,
) -> Result<PathBuf, String> {
    tauri::async_runtime::spawn_blocking(move || {
        resolve(&app.state::<Documents>(), document, &link, wiki)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::Root;
    use std::fs;

    #[test]
    fn relative_and_wiki_links_use_source_folder_then_workspace_without_creating_files() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("notes");
        fs::create_dir(&folder).unwrap();
        let source = folder.join("source.md");
        fs::write(&source, "draft").unwrap();
        fs::write(folder.join("Target.md"), "local").unwrap();
        fs::write(dir.path().join("Target.md"), "root").unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(dir.path()).unwrap()));
        let id = documents
            .restore_recovery(Some((source, None)), "", false)
            .unwrap()
            .0;
        assert_eq!(
            resolve(&documents, Some(id), "Target", true).unwrap(),
            fs::canonicalize(folder.join("Target.md")).unwrap()
        );
        fs::remove_file(folder.join("Target.md")).unwrap();
        assert_eq!(
            resolve(&documents, Some(id), "Target", true).unwrap(),
            fs::canonicalize(dir.path().join("Target.md")).unwrap()
        );
        assert!(resolve(&documents, Some(id), "Target", false).is_err());
        assert!(
            resolve(&documents, None, "missing.md", false)
                .unwrap_err()
                .contains("not found")
        );
        assert!(!dir.path().join("missing.md").exists());
        assert!(resolve(&documents, Some(999), "Target", true).is_err());
    }

    #[test]
    fn id_links_reject_duplicates_even_when_a_local_filename_matches() {
        let dir = tempfile::tempdir().unwrap();
        let local = dir.path().join("local");
        let archive = dir.path().join("archive");
        fs::create_dir(&local).unwrap();
        fs::create_dir(&archive).unwrap();
        fs::write(local.join("source.md"), "").unwrap();
        fs::write(local.join("202611071530.md"), "").unwrap();
        fs::write(local.join("202611071531 Local title.md"), "").unwrap();
        fs::write(archive.join("202611071530 Other title.md"), "").unwrap();
        fs::write(archive.join("202611071531 Other title.md"), "").unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(dir.path()).unwrap()));
        let source = documents
            .restore_recovery(Some((local.join("source.md"), None)), "", false)
            .unwrap()
            .0;
        for link in ["202611071530", "202611071531 Local title"] {
            let error = resolve(&documents, Some(source), link, true).unwrap_err();
            assert!(error.contains("2 notes share"), "{error}");
        }
        // Explicit filenames and paths address a file, not a workspace ID.
        for link in [
            "202611071530.md",
            "202611071531 Local title.md",
            "./202611071531 Local title",
        ] {
            assert!(
                resolve(&documents, Some(source), link, true).is_ok(),
                "{link}"
            );
        }
        assert!(resolve(&documents, Some(source), "202611071530.md", false).is_ok());
    }

    #[test]
    fn id_links_need_a_workspace_and_do_not_treat_title_punctuation_as_an_extension() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("source.md"), "").unwrap();
        let note = dir.path().join("202611071530 New title.md");
        fs::write(&note, "").unwrap();
        let documents = Documents::default();
        let source = documents
            .restore_recovery(Some((dir.path().join("source.md"), None)), "", false)
            .unwrap()
            .0;
        assert!(
            resolve(&documents, Some(source), "202611071530", true)
                .unwrap_err()
                .contains("Open a folder")
        );
        documents.set_root(Some(Root::new(dir.path()).unwrap()));
        assert_eq!(
            resolve(
                &documents,
                Some(source),
                "202611071530 Old title v1.2",
                true
            )
            .unwrap(),
            fs::canonicalize(note).unwrap()
        );
    }

    #[test]
    fn wiki_links_with_an_id_find_the_note_anywhere_after_a_title_change() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("archive")).unwrap();
        let note = dir.path().join("archive/202611071530 New title.md");
        fs::write(&note, "").unwrap();
        fs::write(dir.path().join("202611071531.md"), "").unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(dir.path()).unwrap()));
        let real = fs::canonicalize(&note).unwrap();
        assert_eq!(
            resolve(&documents, None, "202611071530", true).unwrap(),
            real
        );
        assert_eq!(
            resolve(&documents, None, "202611071530 Old title", true).unwrap(),
            real
        );
        // An explicit filename must not silently turn into an ID query when
        // that filename is missing, even though the ID itself exists.
        assert!(resolve(&documents, None, "202611071530 Old title.md", true).is_err());
        // An ID-only filename still resolves when its ID is unique.
        assert_eq!(
            resolve(&documents, None, "202611071531", true).unwrap(),
            fs::canonicalize(dir.path().join("202611071531.md")).unwrap()
        );
        assert!(resolve(&documents, None, "202611071530", false).is_err());
        assert!(
            resolve(&documents, None, "202611079999", true)
                .unwrap_err()
                .contains("No note with ID")
        );
    }

    #[test]
    fn links_do_not_grant_outside_files_or_accept_absolute_paths_and_schemes() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        fs::create_dir(&root).unwrap();
        fs::write(dir.path().join("outside.md"), "private").unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(&root).unwrap()));
        assert!(
            resolve(&documents, None, "../outside.md", false)
                .unwrap_err()
                .contains("outside")
        );
        for link in [
            "/etc/notes.md",
            "C:\\notes.md",
            "https://example.com/a.md",
            "//server/notes.md",
            "script.exe",
            "",
            "../outside.md\0",
        ] {
            assert!(resolve(&documents, None, link, false).is_err(), "{link}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path().join("outside.md"), root.join("escape.md"))
                .unwrap();
            assert!(resolve(&documents, None, "escape.md", false).is_err());
        }
    }

    #[test]
    fn wiki_links_with_dots_in_title_resolve_to_markdown_notes() {
        let dir = tempfile::tempdir().unwrap();
        let v12 = dir.path().join("Release v1.2.md");
        let nodejs = dir.path().join("Node.js.md");
        fs::write(&v12, "# v1.2").unwrap();
        fs::write(&nodejs, "# Node.js").unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(dir.path()).unwrap()));
        assert_eq!(
            resolve(&documents, None, "Release v1.2", true).unwrap(),
            fs::canonicalize(&v12).unwrap()
        );
        assert_eq!(
            resolve(&documents, None, "Node.js", true).unwrap(),
            fs::canonicalize(&nodejs).unwrap()
        );
        // Non-wiki links still require an explicit supported extension.
        assert!(resolve(&documents, None, "Node.js", false).is_err());
    }
}
