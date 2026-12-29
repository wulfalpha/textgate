//! Local images use the same native grants as notes, without exposing a broad
//! asset protocol or accepting arbitrary filesystem paths from document HTML.
use crate::{
    documents::{DocumentId, Documents},
    note_links::resolve_scoped_file,
    workspace::checked_name,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};
use tauri::Manager;

pub(crate) const EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "gif", "webp"];
const LIMIT: u64 = 8 * 1024 * 1024;
const MAX_DROPPED_BATCH: usize = 16;
static DROP_TOKEN: AtomicU64 = AtomicU64::new(1);

// Native OS drag-and-drop paths stay in Rust behind a one-time token; the
// webview never nominates arbitrary filesystem paths to import.
#[derive(Default)]
pub struct DroppedImages(Mutex<HashMap<String, Vec<PathBuf>>>);
#[derive(Debug, Serialize)]
pub struct Image {
    mime: &'static str,
    data: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct SavedImage {
    pub relative: String,
    pub alt: String,
    pub path: String,
}

fn mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("image/webp")
    } else {
        None
    }
}

fn load(
    documents: &Documents,
    document: Option<DocumentId>,
    reference: &str,
) -> Result<Image, String> {
    let path = resolve_scoped_file(documents, document, reference, false, EXTENSIONS)?;
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
    }
    let file = options.open(path).map_err(|error| error.to_string())?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() {
        return Err("Choose a regular image file.".into());
    }
    if metadata.len() > LIMIT {
        return Err("Images must be at most 8 MiB.".into());
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > LIMIT {
        return Err("Images must be at most 8 MiB.".into());
    }
    let mime = mime(&bytes).ok_or("This file is not a supported PNG, JPEG, GIF or WebP image.")?;
    Ok(Image {
        mime,
        data: STANDARD.encode(bytes),
    })
}

fn extension_for_mime(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "png",
    }
}

fn clean_stem(name: Option<&str>) -> String {
    let raw = name.unwrap_or_default().trim();
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw);
    let without_ext = match base.rsplit_once('.') {
        Some((stem, ext))
            if EXTENSIONS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed)) =>
        {
            stem
        }
        _ => base,
    };
    let filtered: String = without_ext
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = filtered
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .trim_matches('.')
        .trim()
        .chars()
        .take(80)
        .collect::<String>()
        .trim_end_matches('.')
        .trim()
        .to_owned();
    if collapsed.is_empty() || checked_name(&collapsed).is_err() {
        "image".into()
    } else {
        collapsed
    }
}

fn save(
    documents: &Documents,
    document: Option<DocumentId>,
    bytes: &[u8],
    name: Option<&str>,
) -> Result<SavedImage, String> {
    if bytes.is_empty() {
        return Err("The pasted image is empty.".into());
    }
    if bytes.len() as u64 > LIMIT {
        return Err("Images must be at most 8 MiB.".into());
    }
    let kind =
        mime(bytes).ok_or("Only PNG, JPEG, GIF and WebP images can be pasted or dropped.")?;
    let extension = extension_for_mime(kind);
    let root = documents.root();
    let note_path = match document {
        Some(id) => documents
            .document_path(id)
            .map_err(|_| "The current tab is no longer open.")?,
        None => None,
    };
    let folder: PathBuf = match (&note_path, &root) {
        (Some(path), Some(root)) => {
            let parent = path
                .parent()
                .ok_or("Could not determine the note's folder.")?;
            if root.contains(path) && !root.contains(parent) {
                return Err("The note's folder is outside the open workspace.".into());
            }
            parent.to_path_buf()
        }
        (Some(path), None) => path
            .parent()
            .ok_or("Could not determine the note's folder.")?
            .to_path_buf(),
        (None, Some(root)) => {
            if !root.contains(root.link_base()) {
                return Err("The open folder moved. Choose Open Folder again.".into());
            }
            root.link_base().to_path_buf()
        }
        (None, None) => {
            return Err("Save this note or open a folder before pasting images.".into());
        }
    };
    if !folder.is_dir() {
        return Err("The destination folder does not exist.".into());
    }
    let stem = clean_stem(name);
    for attempt in 1..=1000u32 {
        let filename = if attempt == 1 {
            format!("{stem}.{extension}")
        } else {
            format!("{stem}-{attempt}.{extension}")
        };
        let candidate = folder.join(&filename);
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(mut file) => {
                if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
                    let _ = fs::remove_file(&candidate);
                    return Err(format!("Could not save image: {error}"));
                }
                documents.remember_grant(&candidate);
                let path = candidate
                    .to_str()
                    .ok_or("The saved image path is not valid Unicode.")?
                    .to_owned();
                return Ok(SavedImage {
                    relative: filename,
                    alt: stem,
                    path,
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Could not save image: {error}")),
        }
    }
    Err("Too many similarly named images already exist in this folder.".into())
}

#[tauri::command]
pub async fn load_note_image(
    app: tauri::AppHandle,
    document: Option<DocumentId>,
    reference: String,
) -> Result<Image, String> {
    tauri::async_runtime::spawn_blocking(move || {
        load(&app.state::<Documents>(), document, &reference)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn stage_dropped(state: &DroppedImages, paths: Vec<PathBuf>) -> Option<(String, usize)> {
    let images: Vec<PathBuf> = paths
        .into_iter()
        .filter(|path| {
            path.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| EXTENSIONS.iter().any(|ok| ext.eq_ignore_ascii_case(ok)))
                && fs::metadata(path).is_ok_and(|meta| meta.is_file())
        })
        .take(MAX_DROPPED_BATCH)
        .collect();
    if images.is_empty() {
        return None;
    }
    let count = images.len();
    let token = format!("drop-{}", DROP_TOKEN.fetch_add(1, Ordering::Relaxed));
    let mut staged = state.0.lock().unwrap();
    if staged.len() >= 16 {
        staged.clear();
    }
    staged.insert(token.clone(), images);
    Some((token, count))
}

fn import_dropped(
    documents: &Documents,
    dropped: &DroppedImages,
    token: &str,
    document: Option<DocumentId>,
) -> Result<Vec<SavedImage>, String> {
    let paths = dropped
        .0
        .lock()
        .unwrap()
        .remove(token)
        .ok_or("The dropped image request expired. Drop the image again.")?;
    let mut saved = Vec::with_capacity(paths.len());
    for path in paths {
        let mut options = fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NONBLOCK);
        }
        let file = options.open(&path).map_err(|error| error.to_string())?;
        let metadata = file.metadata().map_err(|error| error.to_string())?;
        if !metadata.is_file() {
            return Err("Only regular image files can be dropped.".into());
        }
        if metadata.len() > LIMIT {
            return Err("Images must be at most 8 MiB.".into());
        }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        let name = path.file_name().and_then(|n| n.to_str());
        saved.push(save(documents, document, &bytes, name)?);
    }
    Ok(saved)
}

#[tauri::command]
pub async fn import_dropped_images(
    app: tauri::AppHandle,
    token: String,
    document: Option<DocumentId>,
) -> Result<Vec<SavedImage>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        import_dropped(
            &app.state::<Documents>(),
            &app.state::<DroppedImages>(),
            &token,
            document,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn save_note_image(
    app: tauri::AppHandle,
    document: Option<DocumentId>,
    data: String,
    name: Option<String>,
) -> Result<SavedImage, String> {
    // Reject oversized base64 payloads before decoding.
    if data.len() as u64 > (LIMIT / 3 + 2) * 4 {
        return Err("Images must be at most 8 MiB.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = STANDARD
            .decode(data)
            .map_err(|_| "The pasted image data could not be decoded.".to_owned())?;
        save(&app.state::<Documents>(), document, &bytes, name.as_deref())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::Root;
    use std::fs::{self, File};

    #[test]
    fn images_are_scoped_and_loaded_as_exact_bytes_with_size_and_format_checks() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        fs::create_dir(&root).unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(&root).unwrap()));
        let bytes = b"\x89PNG\r\n\x1a\nfixture";
        fs::write(root.join("picture.png"), bytes).unwrap();
        let image = load(&documents, None, "picture.png").unwrap();
        assert_eq!(image.mime, "image/png");
        assert_eq!(STANDARD.decode(image.data).unwrap(), bytes);
        fs::write(dir.path().join("outside.png"), bytes).unwrap();
        assert!(load(&documents, None, "../outside.png").is_err());
        documents.granter()(&dir.path().join("outside.png"));
        assert!(
            load(&documents, None, "../outside.png").is_ok(),
            "an explicit native file grant remains usable through a relative alias"
        );
        fs::write(root.join("wrong.png"), "private text").unwrap();
        assert!(load(&documents, None, "wrong.png").is_err());
        fs::write(root.join("diagram.svg"), "<svg></svg>").unwrap();
        assert!(load(&documents, None, "diagram.svg").is_err());
        File::create(root.join("large.png"))
            .unwrap()
            .set_len(LIMIT + 1)
            .unwrap();
        assert!(
            load(&documents, None, "large.png")
                .unwrap_err()
                .contains("8 MiB")
        );
        assert!(load(&documents, None, "https://example.com/picture.png").is_err());
        #[cfg(unix)]
        {
            fs::write(dir.path().join("private.png"), bytes).unwrap();
            std::os::unix::fs::symlink(dir.path().join("private.png"), root.join("escape.png"))
                .unwrap();
            assert!(load(&documents, None, "escape.png").is_err());
        }
    }

    #[test]
    fn spaces_and_macos_screenshot_spacing_are_preserved_in_file_lookup() {
        let dir = tempfile::tempdir().unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(dir.path()).unwrap()));
        for name in [
            "My screenshot.png",
            "Screenshot 2026-11-06 at 6.40.56\u{202f}PM.png",
        ] {
            let bytes = b"\x89PNG\r\n\x1a\nfixture";
            fs::write(dir.path().join(name), bytes).unwrap();
            let image = load(&documents, None, name).unwrap();
            assert_eq!(STANDARD.decode(image.data).unwrap(), bytes);
        }
    }

    #[test]
    fn saved_notes_resolve_their_own_relative_images() {
        let dir = tempfile::tempdir().unwrap();
        let documents = Documents::default();
        documents.set_root(Some(Root::new(dir.path()).unwrap()));
        let mut loaded = Vec::new();
        for folder in ["one", "two"] {
            let path = dir.path().join(folder);
            fs::create_dir(&path).unwrap();
            fs::write(path.join("note.md"), "![Picture](picture.png)").unwrap();
            let bytes = [b"\x89PNG\r\n\x1a\n".as_slice(), folder.as_bytes()].concat();
            fs::write(path.join("picture.png"), &bytes).unwrap();
            let id = documents
                .restore_recovery(Some((path.join("note.md"), None)), "", false)
                .unwrap()
                .0;
            let image = load(&documents, Some(id), "picture.png").unwrap();
            assert_eq!(STANDARD.decode(&image.data).unwrap(), bytes);
            loaded.push(image.data);
        }
        assert_ne!(loaded[0], loaded[1]);
    }

    #[test]
    fn supported_signatures_are_distinct_and_fake_images_are_refused() {
        for (bytes, expected) in [
            (&b"\xff\xd8\xffdata"[..], "image/jpeg"),
            (&b"GIF89adata"[..], "image/gif"),
            (&b"RIFF1234WEBPdata"[..], "image/webp"),
        ] {
            assert_eq!(mime(bytes), Some(expected));
        }
        assert_eq!(mime(b"<svg onload='alert(1)'>"), None);
        assert_eq!(mime(b"RIFF1234WAVE"), None);
    }

    #[test]
    fn saving_images_validates_format_avoids_overwrites_and_loads_back() {
        let dir = tempfile::tempdir().unwrap();
        let note = dir.path().join("note.md");
        fs::write(&note, "# Note\n").unwrap();
        let documents = Documents::default();
        let png = b"\x89PNG\r\n\x1a\nfixture";
        // Untitled without workspace is refused.
        assert!(save(&documents, None, png, Some("shot.png")).is_err());

        // Saved note outside a workspace saves beside the note and grants reading it.
        let doc = documents
            .restore_recovery(
                Some((note.clone(), Some(b"# Note\n".to_vec()))),
                "# Note\n",
                false,
            )
            .unwrap()
            .0;
        let first = save(&documents, Some(doc), png, Some("My Screenshot.png")).unwrap();
        assert_eq!(first.relative, "My Screenshot.png");
        assert_eq!(first.alt, "My Screenshot");
        assert_eq!(fs::read(dir.path().join("My Screenshot.png")).unwrap(), png);
        assert_eq!(
            load(&documents, Some(doc), &first.relative).unwrap().mime,
            "image/png"
        );

        // Saving the same name again never overwrites; appends -2.
        let png2 = b"\x89PNG\r\n\x1a\nsecond";
        let second = save(&documents, Some(doc), png2, Some("My Screenshot.png")).unwrap();
        assert_eq!(second.relative, "My Screenshot-2.png");
        assert_eq!(fs::read(dir.path().join("My Screenshot.png")).unwrap(), png);
        assert_eq!(
            fs::read(dir.path().join("My Screenshot-2.png")).unwrap(),
            png2
        );

        // SVG, traversal names, and Windows reserved names are handled safely.
        assert!(save(&documents, Some(doc), b"<svg></svg>", Some("bad.svg")).is_err());
        let reserved = save(&documents, Some(doc), png, Some("../CON.png")).unwrap();
        assert_eq!(reserved.relative, "image.png");
        assert!(dir.path().join("image.png").is_file());
    }

    #[test]
    fn staged_native_drop_imports_once_and_ignores_non_images() {
        let src_dir = tempfile::tempdir().unwrap();
        let note_dir = tempfile::tempdir().unwrap();
        let photo = src_dir.path().join("Dropped Photo.jpg");
        let note = note_dir.path().join("index.md");
        let jpg = b"\xff\xd8\xfffixture";
        fs::write(&photo, jpg).unwrap();
        fs::write(src_dir.path().join("readme.md"), "not an image").unwrap();
        fs::write(&note, "# Index\n").unwrap();

        let dropped = DroppedImages::default();
        assert!(stage_dropped(&dropped, vec![src_dir.path().join("readme.md")]).is_none());
        let (token, count) =
            stage_dropped(&dropped, vec![photo, src_dir.path().join("readme.md")]).unwrap();
        assert_eq!(count, 1);

        let documents = Documents::default();
        let doc = documents
            .restore_recovery(
                Some((note, Some(b"# Index\n".to_vec()))),
                "# Index\n",
                false,
            )
            .unwrap()
            .0;
        let saved = import_dropped(&documents, &dropped, &token, Some(doc)).unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].relative, "Dropped Photo.jpg");
        assert_eq!(
            fs::read(note_dir.path().join("Dropped Photo.jpg")).unwrap(),
            jpg
        );
        // Token is one-time use.
        assert!(import_dropped(&documents, &dropped, &token, Some(doc)).is_err());
    }
}
