use super::*;
use crate::workspace::Root;
fn setup(root: &Path, target: &str) -> (Documents, DocumentId) {
    let docs = Documents::default();
    docs.set_root(Some(Root::new(root).unwrap()));
    let id = docs
        .restore_recovery(Some((root.join(target), None)), "", false)
        .unwrap()
        .0;
    (docs, id)
}
#[test]
fn backlink_destinations_decode_paths_but_reject_invalid_fragments_and_remote_links() {
    assert_eq!(
        link_path("Next%20note.md#caf%C3%A9"),
        Some("Next note.md".into())
    );
    for url in [
        "https://example.com/a.md",
        "//host/a.md",
        "#heading",
        "note.md?query",
        "note.md#%ZZ",
        "note.md#%FF",
    ] {
        assert_eq!(link_path(url), None, "{url}");
    }
}
#[test]
fn parsed_backlinks_share_navigation_rules_and_skip_code_images_and_front_matter() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("202611071530 Target.md"), "# Target").unwrap();
    fs::write(dir.path().join("source.md"), "---\nx: '[[202611071530]]'\n---\n\n[ref][next]\n\n[next]: <202611071530 Target.md>\n\n[[202611071530 Old title|Alias]]\n\n`[[202611071530]]`\n\n![image](202611071530%20Target.md)\n\n```\n[[202611071530]]\n```\n").unwrap();
    let (docs, target) = setup(dir.path(), "202611071530 Target.md");
    let result = Index::default().query(&docs, target, vec![]).unwrap();
    assert_eq!(result.entries.len(), 2);
    assert!(result.warnings.is_empty(), "{:?}", result.warnings);
    assert_eq!(result.entries[0].line, 5);
    assert_eq!(result.entries[1].line, 9);
}
#[test]
fn open_buffers_override_disk_and_closing_restores_disk_results() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("target.md"), "").unwrap();
    fs::write(dir.path().join("source.md"), "[[target]]").unwrap();
    let (docs, target) = setup(dir.path(), "target.md");
    let source = docs
        .restore_recovery(Some((dir.path().join("source.md"), None)), "", false)
        .unwrap()
        .0;
    let mut index = Index::default();
    assert_eq!(index.query(&docs, target, vec![]).unwrap().entries.len(), 1);
    assert!(
        index
            .query(
                &docs,
                target,
                vec![OpenBuffer {
                    document: source,
                    contents: "unsaved removal".into()
                }]
            )
            .unwrap()
            .entries
            .is_empty()
    );
    assert_eq!(index.query(&docs, target, vec![]).unwrap().entries.len(), 1);
    fs::write(dir.path().join("source.md"), "external removal").unwrap();
    assert!(
        index
            .query(&docs, target, vec![])
            .unwrap()
            .entries
            .is_empty()
    );
    fs::write(dir.path().join("source.md"), "[[target]]").unwrap();
    fs::rename(dir.path().join("source.md"), dir.path().join("renamed.md")).unwrap();
    assert!(
        index.query(&docs, target, vec![]).unwrap().entries[0]
            .path
            .ends_with("renamed.md")
    );
    fs::remove_file(dir.path().join("renamed.md")).unwrap();
    assert!(
        index
            .query(&docs, target, vec![])
            .unwrap()
            .entries
            .is_empty()
    );
}
#[test]
fn incomplete_inventory_does_not_guess_id_uniqueness_and_deleted_open_sources_keep_their_links() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("202611071530 Target.md"), "").unwrap();
    fs::write(dir.path().join("source.md"), "[[202611071530]]").unwrap();
    let (docs, target) = setup(dir.path(), "202611071530 Target.md");
    let source = docs
        .restore_recovery(Some((dir.path().join("source.md"), None)), "", false)
        .unwrap()
        .0;
    let mut limited = Index {
        entry_limit: 1,
        ..Index::default()
    };
    let result = limited
        .query(
            &docs,
            target,
            vec![OpenBuffer {
                document: source,
                contents: "[[202611071530]]".into(),
            }],
        )
        .unwrap();
    assert!(result.entries.is_empty());
    assert!(
        result
            .warnings
            .iter()
            .any(|s| s.contains("inventory is incomplete"))
    );
    fs::remove_file(dir.path().join("source.md")).unwrap();
    let result = Index::default()
        .query(
            &docs,
            target,
            vec![OpenBuffer {
                document: source,
                contents: "[[202611071530]]".into(),
            }],
        )
        .unwrap();
    assert_eq!(result.entries.len(), 1);
    assert_eq!(result.entries[0].document, Some(source));
}
#[test]
fn duplicate_ids_are_ambiguous_but_explicit_paths_work_and_invalid_utf8_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("202611071530 A.md"), "").unwrap();
    fs::write(dir.path().join("202611071530 B.md"), "").unwrap();
    fs::write(
        dir.path().join("source.md"),
        "[[202611071530]]\n\n[exact](202611071530%20A.md)",
    )
    .unwrap();
    fs::write(dir.path().join("bad.md"), [0xff]).unwrap();
    let (docs, target) = setup(dir.path(), "202611071530 A.md");
    let result = Index::default().query(&docs, target, vec![]).unwrap();
    assert_eq!(result.entries.len(), 1);
    assert!(result.warnings.iter().any(|s| s.contains("UTF-8")));
    assert!(result.warnings.iter().any(|s| s.contains("Ambiguous")));
}
#[test]
fn workspace_changes_discard_old_inventory_and_unicode_columns_are_utf16() {
    let first = tempfile::tempdir().unwrap();
    let second = tempfile::tempdir().unwrap();
    fs::write(first.path().join("target.md"), "").unwrap();
    fs::write(first.path().join("source.md"), "🦋 [[target]]").unwrap();
    let (docs, target) = setup(first.path(), "target.md");
    let mut index = Index::default();
    assert_eq!(
        index.query(&docs, target, vec![]).unwrap().entries[0].column,
        4
    );
    docs.set_root(Some(Root::new(second.path()).unwrap()));
    assert!(index.query(&docs, target, vec![]).is_err());
    fs::write(second.path().join("target.md"), "").unwrap();
    let new_target = docs
        .restore_recovery(Some((second.path().join("target.md"), None)), "", false)
        .unwrap()
        .0;
    assert!(
        index
            .query(&docs, new_target, vec![])
            .unwrap()
            .entries
            .is_empty()
    );
}
#[cfg(unix)]
#[test]
fn symlink_aliases_count_once_and_outside_or_linked_folders_are_not_scanned() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("202611071530 A.md"), "").unwrap();
    fs::write(dir.path().join("source.md"), "[[202611071530]]").unwrap();
    fs::write(outside.path().join("untrusted.md"), "[[202611071530]]").unwrap();
    std::os::unix::fs::symlink(dir.path().join("source.md"), dir.path().join("alias.md")).unwrap();
    std::os::unix::fs::symlink(
        dir.path().join("202611071530 A.md"),
        dir.path().join("202611071530 Alias.md"),
    )
    .unwrap();
    std::os::unix::fs::symlink(outside.path(), dir.path().join("outside")).unwrap();
    let (docs, target) = setup(dir.path(), "202611071530 A.md");
    assert_eq!(
        Index::default()
            .query(&docs, target, vec![])
            .unwrap()
            .entries
            .len(),
        1
    );
}

#[test]
fn node_modules_is_excluded_from_backlinks_inventory() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("Target.md"), "# Target").unwrap();
    fs::create_dir_all(dir.path().join("node_modules/pkg")).unwrap();
    fs::write(dir.path().join("node_modules/pkg/README.md"), "[[Target]]").unwrap();
    fs::write(dir.path().join("Note.md"), "[[Target]]").unwrap();
    let (docs, target) = setup(dir.path(), "Target.md");
    let result = Index::default().query(&docs, target, vec![]).unwrap();
    assert_eq!(result.entries.len(), 1);
    assert_eq!(result.scanned, 2);
}
