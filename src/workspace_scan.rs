//! Shared read-only workspace source scan for search and link health.
use crate::{
    backlinks::{self, FileStamp, Inventory},
    documents::{DocumentId, Documents},
    workspace::{self, Root},
};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
};
const FILE_LIMIT: usize = 4 * 1024 * 1024;
const TOTAL_LIMIT: usize = 64 * 1024 * 1024;
#[derive(Deserialize)]
pub struct OpenBuffer {
    pub(crate) document: DocumentId,
    pub(crate) contents: String,
}
pub(crate) struct Source {
    pub path: PathBuf,
    pub document: Option<DocumentId>,
    pub text: String,
}
#[derive(Default)]
pub(crate) struct Scan {
    pub warnings: Vec<String>,
    pub scanned: usize,
    pub stopped: bool,
}
fn warn(result: &mut Scan, message: String) {
    if result.warnings.len() < 100 {
        result.warnings.push(message);
    }
}
fn normalized(text: &str) -> String {
    text.strip_prefix('\u{feff}')
        .unwrap_or(text)
        .replace("\r\n", "\n")
        .replace('\r', "\n")
}
pub(crate) fn scan(
    documents: &Documents,
    root: &Root,
    buffers: Vec<OpenBuffer>,
    inventory: &Inventory,
    mut visit: impl FnMut(Source) -> bool,
) -> Result<Scan, String> {
    scan_with_cache(
        documents,
        root,
        buffers,
        inventory,
        |_, _| None::<((), usize)>,
        |source, _, _| visit(source),
    )
}

pub(crate) fn scan_with_cache<C>(
    documents: &Documents,
    root: &Root,
    buffers: Vec<OpenBuffer>,
    inventory: &Inventory,
    mut lookup: impl FnMut(&Path, FileStamp) -> Option<(C, usize)>,
    mut visit: impl FnMut(Source, Option<FileStamp>, Option<C>) -> bool,
) -> Result<Scan, String> {
    let mut result = Scan {
        warnings: inventory.warnings.clone(),
        ..Scan::default()
    };
    if !inventory.complete && result.warnings.is_empty() {
        warn(&mut result, "Workspace inventory is incomplete.".into());
    }
    let mut overlays = BTreeMap::new();
    let mut used = 0;
    for buffer in buffers {
        let Some(path) = documents
            .document_path(buffer.document)
            .map_err(|_| "An editor tab changed. Refresh the view.")?
        else {
            continue;
        };
        if !root.contains(&path) {
            continue;
        }
        let real = fs::canonicalize(&path)
            .or_else(|_| {
                fs::canonicalize(path.parent().unwrap_or(&path))
                    .map(|parent| parent.join(path.file_name().unwrap_or_default()))
            })
            .map_err(|_| "An open note moved. Refresh the view.")?;
        // Untitled, hidden and unsupported files are outside workspace scans.
        let Ok(relative) = real.strip_prefix(root.watch_path()) else {
            continue;
        };
        if !inventory.paths.contains(&real)
            && (real.exists()
                || relative
                    .components()
                    .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
                || !real.extension().is_some_and(|ext| {
                    workspace::EXTENSIONS
                        .iter()
                        .any(|allowed| ext.eq_ignore_ascii_case(allowed))
                }))
        {
            continue;
        }
        used += buffer.contents.len();
        if buffer.contents.len() > FILE_LIMIT || used > TOTAL_LIMIT {
            return Err("Open notes exceed the scan limit (4 MiB per note, 64 MiB total). Narrow the workspace or close oversized notes.".into());
        }
        overlays.insert(real, (path, buffer.document, buffer.contents));
    }
    let mut paths = inventory.paths.clone();
    paths.extend(overlays.keys().cloned());
    for path in paths {
        let (source, document, text, stamp, cached) = if let Some((source, document, contents)) =
            overlays.remove(&path)
        {
            // Editor contents already have normalized newlines and no encoding BOM.
            (source, Some(document), contents, None, None)
        } else {
            let read = (|| -> Result<(String, Option<FileStamp>, Option<C>), String> {
                if !root.contains(&path) {
                    return Err("File moved outside the workspace.".into());
                }
                let meta = fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
                if !meta.is_file() {
                    return Err("File changed or is not a regular file. Refresh the view.".into());
                }
                let stamp = backlinks::file_stamp(&meta);
                if let Some(stamp) = stamp
                    && let Some((hit, len)) = lookup(&path, stamp)
                {
                    if used + len > TOTAL_LIMIT {
                        used = TOTAL_LIMIT + 1;
                        return Err("Scan stopped at 64 MiB; results are incomplete.".into());
                    }
                    used += len;
                    return Ok((String::new(), Some(stamp), Some(hit)));
                }
                let mut options = fs::OpenOptions::new();
                options.read(true);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::OpenOptionsExt;
                    // A file replaced with a FIFO or symlink must not block the
                    // search or redirect this read after inventory checks.
                    options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
                }
                let file = options.open(&path).map_err(|e| e.to_string())?;
                let file_meta = file.metadata().map_err(|e| e.to_string())?;
                if !file_meta.is_file() {
                    return Err("Not a regular file.".into());
                }
                let stamp = backlinks::file_stamp(&file_meta);
                let mut bytes = Vec::new();
                file.take((FILE_LIMIT + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|e| e.to_string())?;
                if !root.contains(&path) {
                    return Err("File moved outside the workspace during scanning.".into());
                }
                if bytes.len() > FILE_LIMIT {
                    return Err("File exceeds 4 MiB; skipped.".into());
                }
                if used + bytes.len() > TOTAL_LIMIT {
                    used = TOTAL_LIMIT + 1;
                    return Err("Scan stopped at 64 MiB; results are incomplete.".into());
                }
                used += bytes.len();
                let text = String::from_utf8(bytes)
                    .map(|text| normalized(&text))
                    .map_err(|_| {
                        "Not valid UTF-8; skipped without modifying the file.".to_owned()
                    })?;
                Ok((text, stamp, None))
            })();
            match read {
                Ok((text, stamp, cached)) => (path.clone(), None, text, stamp, cached),
                Err(error) => {
                    warn(
                        &mut result,
                        format!("{}: {error}", workspace::relative_label(root, &path)),
                    );
                    if used > TOTAL_LIMIT {
                        break;
                    } else {
                        continue;
                    }
                }
            }
        };
        result.scanned += 1;
        if !visit(
            Source {
                path: source,
                document,
                text,
            },
            stamp,
            cached,
        ) {
            result.stopped = true;
            break;
        }
    }
    Ok(result)
}
