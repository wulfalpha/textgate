//! Derived link diagnostics. Nothing here creates, repairs, renames or saves notes.
use crate::{
    backlinks::{self, WorkspaceIndex},
    documents::{DocumentId, Documents},
    note_links::{self, LookupError},
    notes,
    workspace::{self, EXTENSIONS, Root},
    workspace_scan::{self, OpenBuffer},
};
use serde::Serialize;
use std::{collections::HashMap, fs, path::PathBuf, sync::Arc};
use tauri::Manager;
const RESULT_LIMIT: usize = 500;
#[derive(Debug, Serialize)]
pub struct Entry {
    path: String,
    label: String,
    document: Option<DocumentId>,
    line: usize,
    column: usize,
    context: String,
    context_column: usize,
    kind: String,
    message: String,
}
#[derive(Debug, Serialize, Default)]
pub struct Results {
    entries: Vec<Entry>,
    warnings: Vec<String>,
    scanned: usize,
}
fn snippet(line: &str, column: usize) -> String {
    let mut units = 0;
    line.chars()
        .skip_while(|ch| {
            let skip = units < column;
            units += ch.len_utf16();
            skip
        })
        .take(240)
        .collect()
}
fn warn(result: &mut Results, message: String) {
    if result.warnings.len() < 100 && !result.warnings.contains(&message) {
        result.warnings.push(message);
    }
}
fn check_root(documents: &Documents, expected: &Root) -> Result<(), String> {
    if !documents.root().is_some_and(|root| {
        root.link_base() == expected.link_base()
            && root.watch_path() == expected.watch_path()
            && fs::canonicalize(root.link_base()).ok().as_deref() == Some(root.watch_path())
    }) {
        return Err("The workspace changed. Refresh Link Health.".into());
    }
    Ok(())
}
#[cfg(test)]
fn query(
    documents: &Documents,
    root: &Root,
    buffers: Vec<OpenBuffer>,
    limit: usize,
    check_images: bool,
) -> Result<Results, String> {
    query_with_index(documents, root, buffers, limit, check_images, None)
}

fn query_with_index(
    documents: &Documents,
    root: &Root,
    buffers: Vec<OpenBuffer>,
    limit: usize,
    check_images: bool,
    index: Option<&WorkspaceIndex>,
) -> Result<Results, String> {
    check_root(documents, root)?;
    let inventory = backlinks::inventory(root, limit);
    let mut result = Results::default();
    let open: HashMap<PathBuf, DocumentId> = documents
        .named_documents()
        .into_iter()
        .filter_map(|(id, path)| fs::canonicalize(&path).ok().map(|real| (real, id)))
        .collect();
    'duplicates: for (id, paths) in &inventory.ids {
        if paths.len() < 2 {
            continue;
        }
        for path in paths {
            if result.entries.len() >= RESULT_LIMIT {
                break 'duplicates;
            }
            let document = open.get(path).copied();
            result.entries.push(Entry {
                path: path.to_string_lossy().into_owned(),
                label: workspace::relative_label(root, path),
                document,
                line: 0,
                column: 0,
                context: String::new(),
                context_column: 0,
                kind: "duplicate_id".into(),
                message: format!("{} notes share ID {id}", paths.len()),
            });
        }
    }
    if !inventory.complete {
        warn(
            &mut result,
            "ID-link checks were skipped because the workspace inventory is incomplete.".into(),
        );
    }
    let mut links_checked = 0;
    let scan = workspace_scan::scan_with_cache(
        documents,
        root,
        buffers,
        &inventory,
        |path, stamp| {
            let parsed = index?.cached_by_stamp(root, path, check_images, stamp)?;
            let len = parsed.text.len();
            Some((parsed, len))
        },
        |source, stamp, cached| {
            if result.entries.len() >= RESULT_LIMIT {
                return false;
            }
            let parsed = match (cached, index) {
                (Some(parsed), _) => parsed,
                (None, Some(index)) => {
                    index.parse_cached(root, &source.path, check_images, source.text, stamp)
                }
                (None, None) => Arc::new(backlinks::parse_links(source.text, check_images)),
            };
            if parsed.truncated {
                warn(
                    &mut result,
                    format!(
                        "{}: only the first 5,000 links were checked.",
                        workspace::relative_label(root, &source.path)
                    ),
                );
            }
            let lines: Vec<_> = parsed.text.split('\n').collect();
            for link in &parsed.links {
                links_checked += 1;
                if links_checked > 100_000 {
                    warn(
                        &mut result,
                        "Stopped after 100,000 links; results are incomplete.".into(),
                    );
                    return false;
                }
                let issue = if link.wiki && notes::link_id(&link.path).is_some() {
                    if !inventory.complete {
                        continue;
                    }
                    let id = notes::link_id(&link.path).unwrap();
                    match inventory.ids.get(id) {
                        Some(paths) if paths.len() == 1 => None,
                        Some(_) => Some(("ambiguous_id", format!("Ambiguous ID: {}", link.path))),
                        None => Some(("missing", format!("Missing note ID: {}", link.path))),
                    }
                } else {
                    let extensions = if link.image {
                        crate::images::EXTENSIONS
                    } else {
                        &EXTENSIONS
                    };
                    let Ok(candidates) = note_links::candidates(
                        Some(root),
                        Some(&source.path),
                        &link.path,
                        link.wiki,
                        extensions,
                    ) else {
                        continue;
                    };
                    match note_links::resolve_candidates(documents, Some(root), candidates) {
                        Ok(_) => None,
                        Err(LookupError::Missing) if link.image => {
                            Some(("missing_image", format!("Missing image: {}", link.path)))
                        }
                        Err(LookupError::Missing) => {
                            Some(("missing", format!("Missing note: {}", link.path)))
                        }
                        Err(LookupError::Blocked) => Some((
                            if link.image {
                                "blocked_image"
                            } else {
                                "blocked"
                            },
                            format!("Outside granted folders: {}", link.path),
                        )),
                        Err(LookupError::Unavailable(error)) => {
                            warn(
                                &mut result,
                                format!(
                                    "{}: target could not be checked: {error}",
                                    workspace::relative_label(root, &source.path)
                                ),
                            );
                            Some((
                                if link.image {
                                    "unavailable_image"
                                } else {
                                    "unavailable"
                                },
                                format!("Could not check: {}", link.path),
                            ))
                        }
                    }
                };
                if let Some((kind, message)) = issue {
                    if result.entries.len() >= RESULT_LIMIT {
                        return false;
                    }
                    result.entries.push(Entry {
                        path: source.path.to_string_lossy().into_owned(),
                        label: workspace::relative_label(root, &source.path),
                        document: source.document,
                        line: link.line,
                        column: link.column,
                        context: snippet(
                            lines.get(link.line.saturating_sub(1)).unwrap_or(&""),
                            link.column.saturating_sub(1),
                        ),
                        context_column: link.column.saturating_sub(1),
                        kind: kind.into(),
                        message,
                    });
                }
            }
            true
        },
    )?;
    result.scanned = scan.scanned;
    for warning in scan.warnings {
        warn(&mut result, warning);
    }
    if result.entries.len() >= RESULT_LIMIT {
        warn(
            &mut result,
            "Showing at most 500 issues; results may be incomplete.".into(),
        );
    }
    check_root(documents, root)?;
    Ok(result)
}
#[tauri::command]
pub async fn workspace_link_health(
    app: tauri::AppHandle,
    workspace: PathBuf,
    buffers: Vec<OpenBuffer>,
    check_images: Option<bool>,
) -> Result<Results, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let documents = app.state::<Documents>();
        let root = documents
            .root()
            .ok_or("Open a folder to check its note links.")?;
        if root.link_base() != workspace {
            return Err("The workspace changed. Refresh Link Health.".into());
        }
        query_with_index(
            &documents,
            &root,
            buffers,
            100_000,
            check_images.unwrap_or(false),
            Some(&app.state::<WorkspaceIndex>()),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (tempfile::TempDir, Documents, Root) {
        let dir = tempfile::tempdir().unwrap();
        let docs = Documents::default();
        let root = Root::new(dir.path()).unwrap();
        docs.set_root(Some(root.clone()));
        (dir, docs, root)
    }
    fn run(docs: &Documents, root: &Root) -> Results {
        query(docs, root, vec![], 1000, false).unwrap()
    }
    #[test]
    fn optional_image_checks_use_open_text_and_report_each_missing_reference() {
        let (dir, docs, root) = setup();
        let path = dir.path().join("note.md");
        fs::write(&path, "![disk](old.png)").unwrap();
        assert!(run(&docs, &root).entries.is_empty());
        let id = docs
            .restore_recovery(Some((path, None)), "", false)
            .unwrap()
            .0;
        fs::write(dir.path().join("a b.png"), []).unwrap();
        let contents = concat!(
            "![ok](a%20b.png?x=1) ![remote](https://example.org/x.png) `![code](x.png)`\n",
            "😀 ![alt][pic]\n![](lost.png)\n\n[pic]: lost.png",
        );
        let scan = || {
            let buffer = OpenBuffer {
                document: id,
                contents: contents.into(),
            };
            query(&docs, &root, vec![buffer], 100, true).unwrap()
        };
        let result = scan();
        assert_eq!(result.entries.len(), 2, "{:?}", result.entries);
        assert!(
            result
                .entries
                .iter()
                .all(|e| e.kind == "missing_image" && e.document == Some(id))
        );
        assert_eq!((result.entries[0].line, result.entries[0].column), (2, 4));
        fs::write(dir.path().join("lost.png"), []).unwrap();
        assert!(scan().entries.is_empty());
    }
    #[test]
    fn missing_links_are_read_only_and_code_front_matter_images_and_web_links_are_ignored() {
        let (dir, docs, root) = setup();
        let text = "\u{feff}---\r\nx: '[[Ignored]]'\r\n---\r\n😀 [[Missing]]\n[ref][r]\n\n[r]: absent.md\n`[[code]]`\n```\n[[fence]]\n```\n![image](missing.md)\n[web](https://example.com)\n[anchor](#here)\n[other](missing.pdf)\n";
        fs::write(dir.path().join("source.md"), text).unwrap();
        let result = run(&docs, &root);
        assert_eq!(result.entries.len(), 2, "{:?}", result.entries);
        assert!(result.entries.iter().all(|e| e.kind == "missing"));
        assert_eq!(result.entries[0].line, 4);
        assert_eq!(result.entries[0].column, 4);
        assert_eq!(result.entries[0].context_column, 3);
        assert!(result.entries[0].context.starts_with("[[Missing]]"));
        assert_eq!(
            fs::read_to_string(dir.path().join("source.md")).unwrap(),
            text
        );
        assert!(!dir.path().join("Missing.md").exists());
        assert!(result.warnings.is_empty());
    }
    #[test]
    fn filename_fallback_and_id_ambiguity_match_navigation() {
        let (dir, docs, root) = setup();
        fs::create_dir(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("Target.md"), "").unwrap();
        fs::write(dir.path().join("202611071530 A.md"), "").unwrap();
        fs::write(dir.path().join("202611071530 B.md"), "").unwrap();
        fs::write(
            dir.path().join("sub/source.md"),
            "[[Target]] [[202611071530 Old title]] [[202611071530 A.md]] [missing](Target.md)",
        )
        .unwrap();
        let result = run(&docs, &root);
        assert_eq!(
            result
                .entries
                .iter()
                .filter(|e| e.kind == "duplicate_id")
                .count(),
            2
        );
        assert_eq!(
            result
                .entries
                .iter()
                .filter(|e| e.kind == "ambiguous_id")
                .count(),
            1
        );
        assert_eq!(
            result
                .entries
                .iter()
                .filter(|e| e.kind == "missing")
                .count(),
            1
        );
        fs::remove_file(dir.path().join("202611071530 B.md")).unwrap();
        let result = run(&docs, &root);
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].kind, "missing");
        fs::write(dir.path().join("sub/Target.md"), "").unwrap();
        assert!(run(&docs, &root).entries.is_empty());
    }
    #[test]
    fn open_drafts_override_disk_and_deleted_sources_remain_inspectable() {
        let (dir, docs, root) = setup();
        let path = dir.path().join("source.md");
        fs::write(&path, "[[DiskMissing]]").unwrap();
        let id = docs
            .restore_recovery(Some((path.clone(), None)), "", false)
            .unwrap()
            .0;
        assert!(
            query(
                &docs,
                &root,
                vec![OpenBuffer {
                    document: id,
                    contents: "removed link".into()
                }],
                100,
                false,
            )
            .unwrap()
            .entries
            .is_empty()
        );
        fs::remove_file(&path).unwrap();
        let result = query(
            &docs,
            &root,
            vec![OpenBuffer {
                document: id,
                contents: "[[DraftMissing]]".into(),
            }],
            100,
            false,
        )
        .unwrap();
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].document, Some(id));
        assert!(!path.exists());
        docs.close(id);
        assert!(
            query(
                &docs,
                &root,
                vec![OpenBuffer {
                    document: id,
                    contents: "[[x]]".into()
                }],
                100,
                false,
            )
            .is_err()
        );
    }
    #[test]
    fn invalid_encoding_incomplete_inventory_and_result_limits_are_explicit() {
        let (dir, docs, root) = setup();
        fs::write(dir.path().join("source.md"), "[[202611071530]]").unwrap();
        fs::write(dir.path().join("202611071530 Target.md"), "").unwrap();
        fs::write(dir.path().join("bad.md"), [0xff]).unwrap();
        let result = query(&docs, &root, vec![], 1, false).unwrap();
        assert!(
            result
                .entries
                .iter()
                .all(|e| !e.message.contains("Missing note ID"))
        );
        assert!(!result.warnings.is_empty());
        assert!(
            run(&docs, &root)
                .warnings
                .iter()
                .any(|w| w.contains("UTF-8"))
        );
        fs::write(dir.path().join("source.md"), "[[Missing]]\n".repeat(501)).unwrap();
        let result = run(&docs, &root);
        assert_eq!(result.entries.len(), 500);
        assert!(result.warnings.iter().any(|w| w.contains("500 issues")));
        docs.set_root(None);
        assert!(query(&docs, &root, vec![], 100, false).is_err());
    }
    #[test]
    fn long_unicode_source_lines_keep_context_at_the_link() {
        let (dir, docs, root) = setup();
        let before = "😀".repeat(300);
        fs::write(
            dir.path().join("source.md"),
            format!("{before} [[Missing]]"),
        )
        .unwrap();
        let result = run(&docs, &root);
        assert_eq!(result.entries[0].column, 602);
        assert_eq!(result.entries[0].context_column, 601);
        assert_eq!(result.entries[0].context, "[[Missing]]");
    }
    #[cfg(unix)]
    #[test]
    fn image_symlinks_outside_the_workspace_are_blocked() {
        let (dir, docs, root) = setup();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("other.png");
        fs::write(&target, []).unwrap();
        std::os::unix::fs::symlink(target, dir.path().join("alias.png")).unwrap();
        fs::write(dir.path().join("note.md"), "![](alias.png)").unwrap();
        let result = query(&docs, &root, vec![], 100, true).unwrap();
        assert_eq!(result.entries[0].kind, "blocked_image");
    }
    #[cfg(unix)]
    #[test]
    fn aliases_count_once_and_external_targets_are_blocked_until_granted() {
        use std::os::unix::fs::symlink;
        let (dir, docs, root) = setup();
        let outside = tempfile::tempdir().unwrap();
        let target = dir.path().join("202611071530 A.md");
        fs::write(&target, "").unwrap();
        symlink(&target, dir.path().join("202611071530 Alias.md")).unwrap();
        let external = outside.path().join("outside.md");
        fs::write(&external, "").unwrap();
        symlink(&external, dir.path().join("outside.md")).unwrap();
        fs::write(dir.path().join("source.md"), "[[202611071530]] [[outside]]").unwrap();
        let result = run(&docs, &root);
        assert_eq!(result.entries.len(), 1);
        assert_eq!(result.entries[0].kind, "blocked");
        docs.granter()(&external);
        assert!(run(&docs, &root).entries.is_empty());
    }
    #[test]
    fn shared_workspace_index_caches_link_health_and_tracks_updates() {
        let (dir, docs, root) = setup();
        let note = dir.path().join("note.md");
        fs::write(&note, "[[Missing]]").unwrap();
        let index = WorkspaceIndex::default();
        let first = query_with_index(&docs, &root, vec![], 100, false, Some(&index)).unwrap();
        assert_eq!(first.entries.len(), 1);
        let second = query_with_index(&docs, &root, vec![], 100, false, Some(&index)).unwrap();
        assert_eq!(second.entries.len(), 1);
        fs::write(&note, "Plain text").unwrap();
        let third = query_with_index(&docs, &root, vec![], 100, false, Some(&index)).unwrap();
        assert!(third.entries.is_empty());
    }
}
