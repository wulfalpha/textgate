use super::*;
use crate::recovery::CheckpointTab;
fn open_target(root: &Path) -> (Documents, DocumentId, Checkpoint) {
    let docs = Documents::default();
    docs.set_root(Some(Root::new(root).unwrap()));
    fs::write(root.join("Old.md"), "disk target").unwrap();
    let id = docs
        .restore_recovery(
            Some((root.join("Old.md"), Some(b"disk target".to_vec()))),
            "unsaved target",
            true,
        )
        .unwrap()
        .0;
    let cp = Checkpoint {
        tabs: vec![CheckpointTab {
            document: id,
            contents: "unsaved target".into(),
            dirty: true,
            anchor: 4,
            head: 4,
        }],
        active: 0,
        closed: false,
    };
    (docs, id, cp)
}
#[test]
fn crash_between_rename_and_progress_checkpoint_maps_drafts_without_replaying_writes() {
    let dir = tempfile::tempdir().unwrap();
    let (docs, _, cp) = open_target(dir.path());
    fs::write(dir.path().join("source.md"), "[[Old]]").unwrap();
    let mut plan = prepare(
        &docs,
        &dir.path().join("Old.md"),
        "New.md",
        cp.clone(),
        None,
    )
    .unwrap();
    let candidates = plan
        .sources
        .iter()
        .map(|source| Candidates {
            key: source.key,
            spans: source
                .text
                .find("Old")
                .map(|from| {
                    vec![Span {
                        from,
                        to: from + 3,
                        wiki: true,
                        reference: false,
                    }]
                })
                .unwrap_or_default(),
        })
        .collect();
    finalize(&mut plan, &docs, candidates).unwrap();
    let path = dir.path().join("private/rename.json");
    begin(
        &plan,
        &docs,
        cp,
        true,
        &path,
        &dir.path().join("private/session.json"),
    )
    .unwrap();
    let mut journal = load(&path).unwrap().unwrap();
    journal.renamed = false;
    let (recovered, warnings) =
        reconcile_journal(journal.before.clone(), Ok(Some(journal.clone())));
    assert!(!warnings.is_empty());
    assert_eq!(recovered.tabs[0].contents, "unsaved target");
    assert!(
        recovered.tabs[0]
            .original
            .as_ref()
            .unwrap()
            .0
            .ends_with("New.md")
    );
    assert!(!dir.path().join("Old.md").exists());
    assert_eq!(
        fs::read_to_string(dir.path().join("source.md")).unwrap(),
        "[[Old]]"
    );
    let mut newer = journal.after.clone();
    newer.tabs[0].contents = "new typing after rename".into();
    let (recovered, _) = reconcile_journal(newer, Ok(Some(journal)));
    assert_eq!(recovered.tabs[0].contents, "new typing after rename");
}
#[test]
fn durable_receipt_recognizes_a_finished_write_without_replacing_it_again() {
    let dir = tempfile::tempdir().unwrap();
    let (docs, _, cp) = open_target(dir.path());
    let source = dir.path().join("source.md");
    fs::write(&source, "[[Old]]").unwrap();
    let mut plan = prepare(
        &docs,
        &dir.path().join("Old.md"),
        "New.md",
        cp.clone(),
        None,
    )
    .unwrap();
    let candidates = plan
        .sources
        .iter()
        .map(|s| Candidates {
            key: s.key,
            spans: s
                .text
                .find("Old")
                .map(|from| {
                    vec![Span {
                        from,
                        to: from + 3,
                        wiki: true,
                        reference: false,
                    }]
                })
                .unwrap_or_default(),
        })
        .collect();
    finalize(&mut plan, &docs, candidates).unwrap();
    let path = dir.path().join("private/rename.json");
    begin(
        &plan,
        &docs,
        cp,
        true,
        &path,
        &dir.path().join("private/session.json"),
    )
    .unwrap();
    step(&docs, &path, &plan.token).unwrap();
    let stamp = identity(&source).unwrap();
    let mut journal = load(&path).unwrap().unwrap();
    journal.steps[0].done = false;
    store(&path, &journal).unwrap();
    let result = step(&docs, &path, &plan.token).unwrap();
    assert_eq!(result.pending, 0);
    assert_eq!(identity(&source).unwrap(), stamp);
    assert_eq!(fs::read_to_string(source).unwrap(), "[[New|Old]]");
}
#[test]
fn failed_receipt_persistence_leaves_the_original_source_bytes_intact() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source.md");
    fs::write(&path, "before").unwrap();
    let result = documents::save_with_receipt(&path, b"after", Some(b"before"), |_| {
        Err(io_failure("Injected journal failure".into()))
    });
    assert!(result.is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "before");
}
#[test]
fn case_only_rename_keeps_the_id_and_updates_explicit_paths() {
    let dir = tempfile::tempdir().unwrap();
    let docs = Documents::default();
    docs.set_root(Some(Root::new(dir.path()).unwrap()));
    let old = dir.path().join("202611071530 old.md");
    fs::write(&old, "").unwrap();
    fs::write(
        dir.path().join("source.md"),
        "[Name](202611071530%20old.md)",
    )
    .unwrap();
    let cp = Checkpoint {
        tabs: vec![],
        active: 0,
        closed: false,
    };
    let mut plan = prepare(&docs, &old, "202611071530 Old.md", cp.clone(), None).unwrap();
    let candidates = plan
        .sources
        .iter()
        .map(|s| Candidates {
            key: s.key,
            spans: s
                .text
                .find("202611071530%20old.md")
                .map(|from| {
                    vec![Span {
                        from,
                        to: from + "202611071530%20old.md".len(),
                        wiki: false,
                        reference: false,
                    }]
                })
                .unwrap_or_default(),
        })
        .collect();
    let preview = finalize(&mut plan, &docs, candidates).unwrap();
    assert!(preview.issues.is_empty(), "{:?}", preview.issues);
    let path = dir.path().join("private/rename.json");
    begin(
        &plan,
        &docs,
        cp,
        true,
        &path,
        &dir.path().join("private/session.json"),
    )
    .unwrap();
    let result = step(&docs, &path, &plan.token).unwrap();
    assert!(result.error.is_none(), "{:?}", result.error);
    assert!(
        fs::read_to_string(dir.path().join("source.md"))
            .unwrap()
            .contains("202611071530%20Old.md")
    );
}
