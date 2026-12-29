//! The workspace: one folder the user chose, whose Markdown and text files the
//! file browser lists and opens. Choosing it grants that folder and nothing
//! outside it; every path is checked after resolving symbolic links, so a link
//! inside the workspace cannot reach elsewhere.

use crate::documents::{DocumentId, Documents};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Ordering,
    fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
};
use tauri::Manager;

/// The chosen folder as the user named it, and where it really is.
#[derive(Clone, Debug)]
pub struct Root {
    given: PathBuf,
    real: PathBuf,
}

impl Root {
    pub(crate) fn link_base(&self) -> &Path {
        &self.given
    }

    pub(crate) fn watch_path(&self) -> &Path {
        &self.real
    }

    pub fn new(given: &Path) -> io::Result<Self> {
        if !fs::metadata(given)?.is_dir() {
            return Err(io::Error::other("Choose a folder."));
        }
        Ok(Self {
            given: given.to_path_buf(),
            real: fs::canonicalize(given)?,
        })
    }

    // Inside the root once symbolic links are resolved. A file that does not
    // exist yet is placed by its folder. Paths with `..` are refused outright.
    pub fn contains(&self, path: &Path) -> bool {
        if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
            return false;
        }
        let real = fs::canonicalize(path).or_else(|_| {
            let (parent, name) = (path.parent(), path.file_name());
            match parent.zip(name) {
                Some((parent, name)) => fs::canonicalize(parent).map(|dir| dir.join(name)),
                None => Err(io::ErrorKind::NotFound.into()),
            }
        });
        real.is_ok_and(|real| real.starts_with(&self.real))
    }

    /// Inside the root and without any hidden (dot-prefixed) segment relative
    /// to the root, so workspace membership never grants `.git/` or `.env`.
    pub fn contains_visible(&self, path: &Path) -> bool {
        if !self.contains(path) {
            return false;
        }
        let real = fs::canonicalize(path).or_else(|_| {
            let (parent, name) = (path.parent(), path.file_name());
            match parent.zip(name) {
                Some((parent, name)) => fs::canonicalize(parent).map(|dir| dir.join(name)),
                None => Err(io::ErrorKind::NotFound.into()),
            }
        });
        real.is_ok_and(|real| {
            real.strip_prefix(&self.real).is_ok_and(|rel| {
                !rel.components()
                    .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
            })
        })
    }

    // An entry inside the workspace that may be renamed or trashed: it exists
    // (a broken link counts), is visible, and is not the workspace folder itself.
    fn entry(&self, path: &Path) -> Result<(), String> {
        if !self.contains_visible(path) || fs::symlink_metadata(path).is_err() {
            return Err("That item is not in the open folder any more. Refresh the list.".into());
        }
        if fs::canonicalize(path).is_ok_and(|real| real == self.real) {
            return Err("The open folder itself cannot be changed here.".into());
        }
        Ok(())
    }
}

pub(crate) fn relative_label(root: &Root, path: &Path) -> String {
    if let Ok(rel) = path
        .strip_prefix(root.link_base())
        .or_else(|_| path.strip_prefix(root.watch_path()))
    {
        return rel.to_string_lossy().replace('\\', "/");
    }
    let real = fs::canonicalize(path)
        .or_else(|_| {
            path.parent()
                .zip(path.file_name())
                .ok_or_else(|| io::Error::other("No parent."))
                .and_then(|(parent, name)| fs::canonicalize(parent).map(|p| p.join(name)))
        })
        .ok();
    real.as_deref()
        .and_then(|p| p.strip_prefix(root.watch_path()).ok())
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Workspace {
    path: String,
    name: String,
}

impl From<&Root> for Workspace {
    fn from(root: &Root) -> Self {
        Self {
            path: root.given.to_string_lossy().into_owned(),
            name: root
                .given
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| root.given.to_string_lossy().into_owned()),
        }
    }
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: String,
    folder: bool,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Listing {
    entries: Vec<Entry>,
    /// Entries left out past the limit.
    omitted: usize,
}

const LIMIT: usize = 1000;
pub(crate) const EXTENSIONS: [&str; 3] = ["md", "markdown", "txt"];

fn shown(name: &str) -> bool {
    !name.starts_with('.') && name != "node_modules"
}

// Natural order, ignoring case: "note 2" before "note 10".
fn natural(a: &str, b: &str) -> Ordering {
    fn chunks(text: &str) -> Vec<(bool, String)> {
        let mut parts: Vec<(bool, String)> = Vec::new();
        for c in text.chars() {
            let digit = c.is_ascii_digit();
            match parts.last_mut() {
                Some((kind, part)) if *kind == digit => part.push(c),
                _ => parts.push((digit, c.to_string())),
            }
        }
        parts
    }
    let (left, right) = (chunks(a), chunks(b));
    for ((ld, l), (rd, r)) in left.iter().zip(&right) {
        let order = if *ld && *rd {
            let (l, r) = (l.trim_start_matches('0'), r.trim_start_matches('0'));
            l.len().cmp(&r.len()).then_with(|| l.cmp(r))
        } else {
            l.to_lowercase().cmp(&r.to_lowercase())
        };
        if order != Ordering::Equal {
            return order;
        }
    }
    left.len().cmp(&right.len()).then_with(|| a.cmp(b))
}

// One folder's entries: folders, then Markdown and text files, each in natural
// order. Hidden entries, other files, broken links and links leading outside
// the workspace are left out.
fn list(root: &Root, folder: &Path, limit: usize) -> io::Result<Listing> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let path = entry.path();
        let (Some(name), Some(text)) =
            (entry.file_name().to_str().map(str::to_owned), path.to_str())
        else {
            continue;
        };
        if !shown(&name) {
            continue;
        }
        let Ok(meta) = fs::metadata(&path) else {
            continue;
        };
        let wanted = meta.is_dir()
            || (meta.is_file()
                && path
                    .extension()
                    .and_then(|extension| extension.to_str())
                    .is_some_and(|extension| {
                        EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
                    }));
        if !wanted || (entry.file_type()?.is_symlink() && !root.contains(&path)) {
            continue;
        }
        entries.push(Entry {
            path: text.to_owned(),
            name,
            folder: meta.is_dir(),
        });
    }
    entries.sort_by(|a, b| {
        b.folder
            .cmp(&a.folder)
            .then_with(|| natural(&a.name, &b.name))
    });
    let omitted = entries.len().saturating_sub(limit);
    entries.truncate(limit);
    Ok(Listing { entries, omitted })
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    File,
    Folder,
}

// Names for new files and folders: one path component, visible in the browser,
// and valid on every platform, so notes stay portable.
pub(crate) fn checked_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Enter a name.".into());
    }
    if name.contains(['/', '\\']) {
        return Err("Names cannot contain / or \\. Create the folder first.".into());
    }
    if name.starts_with('.') {
        return Err("Names starting with a dot are hidden in the file browser.".into());
    }
    if let Some(c) = name
        .chars()
        .find(|c| c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err(format!("Names cannot contain {c:?}."));
    }
    if name.ends_with('.') {
        return Err("Names cannot end with a dot.".into());
    }
    let stem = name.split('.').next().unwrap_or(name);
    if is_reserved_windows_name(stem) {
        return Err("That name is reserved by the operating system.".into());
    }
    Ok(name)
}

fn is_reserved_windows_name(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

fn known_extension(name: &str) -> bool {
    Path::new(name)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()))
}

// New files are Markdown unless named as Markdown or text already.
pub(crate) fn file_name(name: &str) -> String {
    if known_extension(name) {
        name.to_owned()
    } else {
        format!("{name}.md")
    }
}

// Creates an empty file or a folder inside `folder`; never replaces anything.
fn create(root: &Root, folder: &Path, name: &str, kind: Kind) -> Result<PathBuf, String> {
    let name = checked_name(name)?;
    if !root.contains(folder) || !folder.is_dir() {
        return Err("That folder is outside the open folder.".into());
    }
    let path = match kind {
        Kind::File => folder.join(file_name(name)),
        Kind::Folder => folder.join(name),
    };
    let created = match kind {
        Kind::File => fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map(drop),
        Kind::Folder => fs::create_dir(&path),
    };
    created.map_err(|error| match error.kind() {
        io::ErrorKind::AlreadyExists => format!(
            "{} already exists.",
            path.file_name().unwrap_or_default().to_string_lossy()
        ),
        _ => error.to_string(),
    })?;
    Ok(path)
}

// Two names for one entry, as on case-insensitive file systems (`a.md` and `A.md`).
// Distinct hard links share an inode too, so require case-only filename equality
// on Unix; otherwise POSIX rename(2) would silently succeed as a no-op.
fn same_entry(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let case_only = a.parent() == b.parent()
            && a.file_name()
                .and_then(|n| n.to_str())
                .zip(b.file_name().and_then(|n| n.to_str()))
                .is_some_and(|(x, y)| x != y && x.to_lowercase() == y.to_lowercase());
        case_only
            && matches!((fs::symlink_metadata(a), fs::symlink_metadata(b)),
                (Ok(a), Ok(b)) if a.dev() == b.dev() && a.ino() == b.ino())
    }
    #[cfg(windows)]
    {
        use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FileIdInfo,
            GetFileInformationByHandleEx,
        };
        // Keep both handles open while comparing ids. Open the entry itself,
        // including folders and links, rather than following a link's target.
        let entry = |path: &Path| -> Option<(fs::File, FILE_ID_INFO)> {
            let file = fs::OpenOptions::new()
                .access_mode(0)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(path)
                .ok()?;
            // SAFETY: FILE_ID_INFO contains only integer fields and the API
            // receives a correctly sized, writable buffer and a live handle.
            let mut info: FILE_ID_INFO = unsafe { std::mem::zeroed() };
            let success = unsafe {
                GetFileInformationByHandleEx(
                    file.as_raw_handle(),
                    FileIdInfo,
                    (&mut info as *mut FILE_ID_INFO).cast(),
                    std::mem::size_of::<FILE_ID_INFO>() as u32,
                )
            };
            (success != 0).then_some((file, info))
        };
        matches!((entry(a), entry(b)), (Some((_a, a)), Some((_b, b)))
            if a.VolumeSerialNumber == b.VolumeSerialNumber
                && a.FileId.Identifier == b.FileId.Identifier)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Renamed {
    pub(crate) path: String,
    /// Open documents that moved, with their new paths.
    pub(crate) documents: Vec<(DocumentId, String)>,
}

// Renames within the same folder. A file keeps its extension unless the new
// name gives Markdown or text one. Never replaces another entry.
pub(crate) fn rename(
    documents: &Documents,
    root: &Root,
    path: &Path,
    name: &str,
) -> Result<Renamed, String> {
    root.entry(path)?;
    let name = checked_name(name)?;
    let folder = fs::metadata(path).is_ok_and(|meta| meta.is_dir());
    let name = match path.extension().and_then(|extension| extension.to_str()) {
        Some(extension) if !folder && !known_extension(name) => format!("{name}.{extension}"),
        _ if !folder => file_name(name),
        _ => name.to_owned(),
    };
    let to = path.with_file_name(&name);
    let text = |path: &Path| {
        path.to_str()
            .map(str::to_owned)
            .ok_or_else(|| "The name is not valid Unicode.".to_owned())
    };
    if to == path {
        return Ok(Renamed {
            path: text(&to)?,
            documents: Vec::new(),
        });
    }
    let same = fs::symlink_metadata(&to).is_ok() && same_entry(path, &to);
    if fs::symlink_metadata(&to).is_ok() && !same {
        return Err(format!("{name} already exists."));
    }
    // The rename itself refuses to replace, in case something appears at `to`
    // after the check above.
    let moved = documents
        .rename(path, &to, same)
        .map_err(|error| match error.kind() {
            io::ErrorKind::AlreadyExists => format!("{name} already exists."),
            _ => error.to_string(),
        })?;
    Ok(Renamed {
        path: text(&to)?,
        documents: moved
            .into_iter()
            .filter_map(|(id, path)| Some((id, path.to_str()?.to_owned())))
            .collect(),
    })
}

// The workspace is remembered as one line in Textgate's config folder.
fn stored_at(app: &tauri::AppHandle) -> Option<PathBuf> {
    Some(
        app.path()
            .config_dir()
            .ok()?
            .join("textgate")
            .join("workspace"),
    )
}

fn store(file: &Path, folder: Option<&Path>) -> io::Result<()> {
    match folder {
        Some(folder) => {
            let parent = file
                .parent()
                .ok_or_else(|| io::Error::other("No config directory."))?;
            fs::create_dir_all(parent)?;
            let text = folder
                .to_str()
                .ok_or_else(|| io::Error::other("The folder path is not valid Unicode."))?;
            let mut temp = tempfile::Builder::new()
                .prefix(".workspace-")
                .tempfile_in(parent)?;
            temp.write_all(text.as_bytes())?;
            temp.as_file().sync_all()?;
            temp.persist(file).map_err(|error| error.error)?;
            #[cfg(unix)]
            if let Ok(dir) = fs::File::open(parent) {
                let _ = dir.sync_all();
            }
            Ok(())
        }
        None => match fs::remove_file(file) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        },
    }
}

fn stored(file: &Path) -> Option<PathBuf> {
    let text = fs::read_to_string(file).ok()?;
    let path = PathBuf::from(text.trim_end_matches(['\r', '\n']));
    path.is_absolute().then_some(path)
}

/// Reopens the remembered workspace at startup, if the folder still exists.
pub fn restore(app: &tauri::AppHandle) {
    let folder = stored_at(app).and_then(|file| stored(&file));
    if let Some(root) = folder.and_then(|folder| Root::new(&folder).ok()) {
        app.state::<Documents>().set_root(Some(root));
    }
}

fn opened(documents: &Documents, path: &Path) -> Result<Root, String> {
    if !documents.chosen(path) {
        return Err("Choose the folder through File → Open Folder first.".into());
    }
    Root::new(path).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn open_workspace(
    app: tauri::AppHandle,
    documents: tauri::State<'_, Documents>,
    path: PathBuf,
) -> Result<Workspace, String> {
    let root = opened(&documents, &path)?;
    Ok(adopt(&app, &documents, root))
}

// Makes a folder the workspace and remembers it for the next launch.
fn adopt(app: &tauri::AppHandle, documents: &Documents, root: Root) -> Workspace {
    if let Some(file) = stored_at(app) {
        // Not remembering it is no reason to refuse the folder now.
        let _ = store(&file, Some(&root.given));
    }
    let workspace = Workspace::from(&root);
    documents.set_root(Some(root));
    workspace
}

/// A folder passed on the command line or by the OS, which grants it as the
/// workspace just as choosing it in the Open Folder dialog does.
pub fn launched(app: &tauri::AppHandle, path: &Path) -> Result<Workspace, String> {
    let root = Root::new(path).map_err(|error| error.to_string())?;
    Ok(adopt(app, &app.state::<Documents>(), root))
}

#[tauri::command]
pub fn workspace(documents: tauri::State<'_, Documents>) -> Option<Workspace> {
    documents.root().as_ref().map(Workspace::from)
}

#[tauri::command]
pub fn close_workspace(app: tauri::AppHandle, documents: tauri::State<'_, Documents>) {
    if let Some(root) = documents.root() {
        documents.forget_grant(&root.given);
        documents.forget_grant(&root.real);
    }
    documents.set_root(None);
    if let Some(file) = stored_at(&app) {
        let _ = store(&file, None);
    }
}

#[tauri::command]
pub async fn list_folder(app: tauri::AppHandle, path: PathBuf) -> Result<Listing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .state::<Documents>()
            .root()
            .ok_or("No folder is open.")?;
        if !root.contains_visible(&path) {
            return Err("That folder is outside the open folder.".into());
        }
        list(&root, &path, LIMIT).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn create_entry(
    app: tauri::AppHandle,
    folder: PathBuf,
    name: String,
    kind: Kind,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .state::<Documents>()
            .root()
            .ok_or("No folder is open.")?;
        let path = create(&root, &folder, &name, kind)?;
        path.to_str()
            .map(str::to_owned)
            .ok_or_else(|| "The name is not valid Unicode.".into())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn rename_entry(
    app: tauri::AppHandle,
    path: PathBuf,
    name: String,
) -> Result<Renamed, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let documents = app.state::<Documents>();
        let root = documents.root().ok_or("No folder is open.")?;
        rename(&documents, &root, &path, &name)
    })
    .await
    .map_err(|error| error.to_string())?
}

// Moves an entry to the system trash, never deleting it outright. Returns the
// open documents whose files went with it; they stay open.
fn trash_entry_in(
    documents: &Documents,
    root: &Root,
    path: &Path,
) -> Result<Vec<DocumentId>, String> {
    root.entry(path)?;
    let holding = documents.holding(path).map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    let trash = {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        // Finder scripting would ask for permission to control Finder.
        let mut trash = trash::TrashContext::default();
        trash.set_delete_method(DeleteMethod::NsFileManager);
        trash
    };
    #[cfg(not(target_os = "macos"))]
    let trash = trash::TrashContext::default();
    trash
        .delete(path)
        .map_err(|error| format!("Could not move it to the trash: {error}"))?;
    Ok(holding)
}

#[tauri::command]
pub async fn trash_entry(app: tauri::AppHandle, path: PathBuf) -> Result<Vec<DocumentId>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let documents = app.state::<Documents>();
        let root = documents.root().ok_or("No folder is open.")?;
        trash_entry_in(&documents, &root, &path)
    })
    .await
    .map_err(|error| error.to_string())?
}

// Shows an entry in the system file manager. Only for entries in the workspace,
// so the page cannot probe other paths.
#[tauri::command]
pub async fn reveal_entry(app: tauri::AppHandle, path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = app
            .state::<Documents>()
            .root()
            .ok_or("No folder is open.")?;
        if !root.contains(&path) || fs::symlink_metadata(&path).is_err() {
            return Err("That item is not in the open folder any more. Refresh the list.".into());
        }
        tauri_plugin_opener::reveal_item_in_dir(&path)
            .map_err(|error| format!("Could not show it in the file manager: {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests;
