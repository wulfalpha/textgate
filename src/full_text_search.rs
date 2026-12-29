//! Read-only source search. Each query rebuilds its view from the scoped inventory
//! and editor snapshots; no index or metadata is written into the workspace.
use crate::workspace_scan::OpenBuffer;
use crate::{
    backlinks,
    documents::{DocumentId, Documents},
    workspace::{self, Root},
};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::Manager;

const RESULT_LIMIT: usize = 200;

#[derive(Debug, Serialize)]
pub struct Entry {
    path: String,
    label: String,
    document: Option<DocumentId>,
    line: usize,
    from: usize,
    to: usize,
    context_from: usize,
    context: String,
}
#[derive(Debug, Serialize, Default)]
pub struct Results {
    entries: Vec<Entry>,
    warnings: Vec<String>,
}
fn warn(result: &mut Results, message: String) {
    if result.warnings.len() < 100 {
        result.warnings.push(message);
    }
}
fn folded(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}
// Lowercase can expand a character. Preserve original byte/UTF-16 boundaries
// rather than using offsets into the folded string as editor positions.
fn matching_lines(
    text: &str,
    query: &str,
    path: &Path,
    label: &str,
    document: Option<DocumentId>,
    result: &mut Results,
) -> bool {
    let ascii_query = query.is_ascii();
    let query_bytes = query.as_bytes();
    let mut lower = String::new();
    let mut boundaries = Vec::new();
    let mut offset = 0;
    for (number, line) in text.split('\n').enumerate() {
        if ascii_query && line.is_ascii() {
            let bytes = line.as_bytes();
            if bytes.len() >= query_bytes.len() {
                let mut i = 0;
                while i + query_bytes.len() <= bytes.len() {
                    if bytes[i..i + query_bytes.len()].eq_ignore_ascii_case(query_bytes) {
                        if result.entries.len() == RESULT_LIMIT {
                            return false;
                        }
                        let left = i.saturating_sub(60);
                        let right = (i + query_bytes.len() + 60).min(bytes.len());
                        result.entries.push(Entry {
                            path: path.to_string_lossy().into_owned(),
                            label: label.to_owned(),
                            document,
                            line: number + 1,
                            from: offset + i,
                            to: offset + i + query_bytes.len(),
                            context_from: offset + left,
                            context: line[left..right].to_owned(),
                        });
                        i += query_bytes.len();
                    } else {
                        i += 1;
                    }
                }
            }
            offset += line.len() + 1;
            continue;
        }
        lower.clear();
        let mut units = 0;
        for ch in line.chars() {
            lower.extend(ch.to_lowercase());
            units += ch.len_utf16();
        }
        if lower.contains(query) {
            boundaries.clear();
            let mut folded_len = 0;
            let mut cur_units = 0;
            for (byte, ch) in line.char_indices() {
                boundaries.push((folded_len, byte, cur_units));
                for c in ch.to_lowercase() {
                    folded_len += c.len_utf8();
                }
                cur_units += ch.len_utf16();
            }
            boundaries.push((folded_len, line.len(), cur_units));
            for (start, _) in lower.match_indices(query) {
                let Ok(a) = boundaries.binary_search_by_key(&start, |b| b.0) else {
                    continue;
                };
                let Ok(b) = boundaries.binary_search_by_key(&(start + query.len()), |b| b.0) else {
                    continue;
                };
                if result.entries.len() == RESULT_LIMIT {
                    return false;
                }
                let left = a.saturating_sub(60);
                let right = (b + 60).min(boundaries.len() - 1);
                result.entries.push(Entry {
                    path: path.to_string_lossy().into_owned(),
                    label: label.to_owned(),
                    document,
                    line: number + 1,
                    from: offset + boundaries[a].2,
                    to: offset + boundaries[b].2,
                    context_from: offset + boundaries[left].2,
                    context: line[boundaries[left].1..boundaries[right].1].to_owned(),
                });
            }
        }
        offset += units + 1;
    }
    true
}
fn search(
    documents: &Documents,
    root: &Root,
    query: &str,
    buffers: Vec<OpenBuffer>,
    entry_limit: usize,
) -> Result<Results, String> {
    if query.chars().count() > 256 {
        return Err("Search is limited to 256 characters.".into());
    }
    if query.contains(['\r', '\n']) {
        return Err("Search for text on one line at a time.".into());
    }
    let mut result = Results::default();
    if query.is_empty() {
        return Ok(result);
    }
    let query = folded(query);
    let inventory = backlinks::inventory(root, entry_limit);
    let scan = crate::workspace_scan::scan(documents, root, buffers, &inventory, |source| {
        matching_lines(
            &source.text,
            &query,
            &source.path,
            &workspace::relative_label(root, &source.path),
            source.document,
            &mut result,
        )
    })?;
    result.warnings = scan.warnings;
    if scan.stopped {
        warn(
            &mut result,
            "Showing the first 200 matches. Narrow the search to see others.".into(),
        );
    }
    Ok(result)
}
fn check_root(documents: &Documents, expected: &Root) -> Result<(), String> {
    if !documents.root().is_some_and(|root| {
        root.link_base() == expected.link_base()
            && root.watch_path() == expected.watch_path()
            && root.contains(root.link_base())
    }) {
        return Err("The workspace changed. Reopen Search Folder.".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn search_workspace_text(
    app: tauri::AppHandle,
    workspace: PathBuf,
    query: String,
    buffers: Vec<OpenBuffer>,
) -> Result<Results, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let documents = app.state::<Documents>();
        let root = documents
            .root()
            .ok_or("Open a folder to search its contents.")?;
        if root.link_base() != workspace {
            return Err("The workspace changed. Reopen Search Folder.".into());
        }
        check_root(&documents, &root)?;
        let result = search(&documents, &root, &query, buffers, 100_000)?;
        check_root(&documents, &root)?;
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    const FILE_LIMIT: usize = 4 * 1024 * 1024;
    fn normalized(text: &str) -> String {
        text.strip_prefix('\u{feff}')
            .unwrap_or(text)
            .replace("\r\n", "\n")
            .replace('\r', "\n")
    }

    fn setup() -> (tempfile::TempDir, Documents, Root) {
        let dir = tempfile::tempdir().unwrap();
        let root = Root::new(dir.path()).unwrap();
        let docs = Documents::default();
        docs.set_root(Some(root.clone()));
        (dir, docs, root)
    }
    fn query(docs: &Documents, root: &Root, text: &str) -> Results {
        search(docs, root, text, vec![], 1000).unwrap()
    }
    #[test]
    fn literal_source_matches_preserve_bytes_and_use_editor_offsets() {
        let (dir, docs, root) = setup();
        let path = dir.path().join("note.md");
        let original = "\u{feff}😀 CAFÉ\r\n---\rx: CAFÉ\n---\n`café` [CAFÉ]\n";
        fs::write(&path, original).unwrap();
        let result = query(&docs, &root, "café");
        assert_eq!(result.entries.len(), 4);
        assert_eq!((result.entries[0].from, result.entries[0].to), (3, 7));
        assert_eq!(result.entries[1].line, 3);
        let units: Vec<_> = normalized(original).encode_utf16().collect();
        for entry in result.entries {
            assert_eq!(
                String::from_utf16(&units[entry.from..entry.to])
                    .unwrap()
                    .to_lowercase(),
                "café"
            );
        }
        assert_eq!(query(&docs, &root, "[CAFÉ]").entries.len(), 1);
        assert_eq!(fs::read(&path).unwrap(), original.as_bytes());
        assert!(query(&docs, &root, "").entries.is_empty());
        assert!(search(&docs, &root, &"x".repeat(257), vec![], 100).is_err());
        assert!(search(&docs, &root, "two\nlines", vec![], 100).is_err());
    }
    #[test]
    fn expanded_lowercase_and_bounded_context_keep_original_positions() {
        let (dir, docs, root) = setup();
        fs::write(
            dir.path().join("note.md"),
            format!("{}İ 😀 İ{}", "a".repeat(1000), "z".repeat(1000)),
        )
        .unwrap();
        let results = query(&docs, &root, "i\u{307}");
        assert_eq!(results.entries.len(), 2);
        assert_eq!(
            (results.entries[0].from, results.entries[0].to),
            (1000, 1001)
        );
        assert_eq!(
            (results.entries[1].from, results.entries[1].to),
            (1005, 1006)
        );
        assert!(results.entries[0].context.chars().count() < 130);
        assert!(
            query(&docs, &root, "i").entries.is_empty(),
            "do not select only part of a lowercase expansion"
        );
    }
    #[test]
    fn unsaved_and_deleted_open_notes_override_disk_without_writing() {
        let (dir, docs, root) = setup();
        let path = dir.path().join("note.md");
        fs::write(&path, "disk text").unwrap();
        let id = docs
            .restore_recovery(Some((path.clone(), None)), "", false)
            .unwrap()
            .0;
        let overlay = || {
            vec![OpenBuffer {
                document: id,
                contents: "unsaved needle".into(),
            }]
        };
        assert!(
            search(&docs, &root, "disk", overlay(), 100)
                .unwrap()
                .entries
                .is_empty()
        );
        let result = search(&docs, &root, "needle", overlay(), 100).unwrap();
        assert_eq!(result.entries[0].document, Some(id));
        assert_eq!(fs::read_to_string(&path).unwrap(), "disk text");
        fs::remove_file(&path).unwrap();
        assert_eq!(
            search(&docs, &root, "needle", overlay(), 100)
                .unwrap()
                .entries
                .len(),
            1
        );
        assert!(!path.exists());
        docs.close(id);
        assert!(search(&docs, &root, "needle", overlay(), 100).is_err());
        assert!(query(&docs, &root, "needle").entries.is_empty());
    }
    #[test]
    fn changed_disk_invalid_encoding_and_limits_are_reported() {
        let (dir, docs, root) = setup();
        let path = dir.path().join("note.md");
        fs::write(&path, "old").unwrap();
        assert_eq!(query(&docs, &root, "old").entries.len(), 1);
        fs::write(&path, "new").unwrap();
        assert!(query(&docs, &root, "old").entries.is_empty());
        assert_eq!(query(&docs, &root, "new").entries.len(), 1);
        fs::write(dir.path().join("invalid.md"), [0xff]).unwrap();
        fs::write(dir.path().join("large.md"), vec![b'x'; FILE_LIMIT + 1]).unwrap();
        let result = query(&docs, &root, "new");
        assert_eq!(result.entries.len(), 1);
        assert!(result.warnings.iter().any(|w| w.contains("UTF-8")));
        assert!(result.warnings.iter().any(|w| w.contains("4 MiB")));
        assert!(
            !search(&docs, &root, "new", vec![], 1)
                .unwrap()
                .warnings
                .is_empty()
        );
        fs::write(&path, "hit ".repeat(201)).unwrap();
        let result = query(&docs, &root, "hit");
        assert_eq!(result.entries.len(), 200);
        assert!(result.warnings.iter().any(|w| w.contains("200 matches")));
        docs.set_root(None);
        assert!(check_root(&docs, &root).is_err());
        let other = tempfile::tempdir().unwrap();
        docs.set_root(Some(Root::new(other.path()).unwrap()));
        assert!(check_root(&docs, &root).is_err());
    }
    #[test]
    fn oversized_buffers_never_fall_back_to_stale_disk_contents() {
        let (dir, docs, root) = setup();
        let path = dir.path().join("note.md");
        fs::write(&path, "needle").unwrap();
        let id = docs
            .restore_recovery(Some((path, None)), "", false)
            .unwrap()
            .0;
        assert!(
            search(
                &docs,
                &root,
                "needle",
                vec![OpenBuffer {
                    document: id,
                    contents: "x".repeat(FILE_LIMIT + 1)
                }],
                100
            )
            .is_err()
        );
    }
    #[cfg(unix)]
    #[test]
    fn scoped_inventory_deduplicates_aliases_and_excludes_hidden_and_external_notes() {
        use std::os::unix::fs::symlink;
        let (dir, docs, root) = setup();
        let outside = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("note.md"), "needle").unwrap();
        fs::write(dir.path().join(".hidden.md"), "needle").unwrap();
        fs::write(outside.path().join("outside.md"), "needle").unwrap();
        symlink(dir.path().join("note.md"), dir.path().join("alias.md")).unwrap();
        symlink(
            outside.path().join("outside.md"),
            dir.path().join("outside.md"),
        )
        .unwrap();
        symlink(outside.path(), dir.path().join("linked")).unwrap();
        let external = docs
            .restore_recovery(Some((outside.path().join("outside.md"), None)), "", false)
            .unwrap()
            .0;
        let result = search(
            &docs,
            &root,
            "needle",
            vec![OpenBuffer {
                document: external,
                contents: "needle".into(),
            }],
            100,
        )
        .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].label, "note.md");
        // A visible Markdown alias may resolve to a differently named target.
        // Its open editor must still override that target's disk contents.
        fs::write(dir.path().join("target.data"), "disk needle").unwrap();
        symlink(
            dir.path().join("target.data"),
            dir.path().join("visible.md"),
        )
        .unwrap();
        let id = docs
            .restore_recovery(Some((dir.path().join("visible.md"), None)), "", false)
            .unwrap()
            .0;
        let result = search(
            &docs,
            &root,
            "draft",
            vec![OpenBuffer {
                document: id,
                contents: "draft needle".into(),
            }],
            100,
        )
        .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].document, Some(id));
    }
}
