use super::*;
use crate::recovery::CheckpointTab;
fn checkpoint(tabs: Vec<(DocumentId, String, bool)>) -> Checkpoint {
    Checkpoint {
        tabs: tabs
            .into_iter()
            .map(|(document, contents, dirty)| CheckpointTab {
                document,
                contents,
                dirty,
                anchor: 0,
                head: 0,
            })
            .collect(),
        active: 0,
        closed: false,
    }
}
fn setup(path: &Path) -> Documents {
    let docs = Documents::default();
    docs.set_root(Some(Root::new(path).unwrap()));
    docs
}
fn spans(plan: &Plan, values: &[(&str, bool, bool)]) -> Vec<Candidates> {
    plan.sources
        .iter()
        .map(|source| Candidates {
            key: source.key,
            spans: values
                .iter()
                .filter_map(|(value, wiki, reference)| {
                    source.text.find(value).map(|from| Span {
                        from: source.text[..from].encode_utf16().count(),
                        to: source.text[..from + value.len()].encode_utf16().count(),
                        wiki: *wiki,
                        reference: *reference,
                    })
                })
                .collect(),
        })
        .collect()
}
#[test]
fn reference_rename_preserves_cr_crlf_lf_and_excluded_code_bytes() {
    for ending in ["\r", "\r\n", "\n"] {
        let dir = tempfile::tempdir().unwrap();
        let docs = setup(dir.path());
        let old = dir.path().join("Old.md");
        fs::write(&old, "# Old").unwrap();
        let source = dir.path().join("source.md");
        let text = format!(
            "\u{feff}{}",
            [
                "😀 [one][ref] [two][ref]",
                "",
                "[ref]: <Old.md> \"Keep title\"",
                "",
                "```md",
                "[[Ignored]] [Code](Old.md)",
                "```",
                "tail  "
            ]
            .join(ending)
        );
        fs::write(&source, &text).unwrap();
        let cp = checkpoint(vec![]);
        let mut plan = prepare(&docs, &old, "New.md", cp.clone(), None).unwrap();
        let candidates = spans(&plan, &[("Old.md", false, true)]);
        let preview = finalize(&mut plan, &docs, candidates).unwrap();
        assert!(preview.issues.is_empty(), "{:?}", preview.issues);
        assert_eq!(preview.files.len(), 1);
        assert_eq!(fs::read(&source).unwrap(), text.as_bytes());
        let journal = dir.path().join("private/rename.json");
        let session = dir.path().join("private/session.json");
        begin(&plan, &docs, cp, true, &journal, &session).unwrap();
        let result = step(&docs, &journal, &plan.token).unwrap();
        assert!(result.error.is_none(), "{:?}", result.error);
        assert_eq!(result.pending, 0);
        assert_eq!(
            fs::read(&source).unwrap(),
            text.replacen("Old.md", "New.md", 1).as_bytes()
        );
    }
}
#[test]
fn preview_preserves_ids_aliases_fragments_bom_and_mixed_endings_and_writes_only_after_rename() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("202611071530 Old.md");
    fs::write(&old, "# Old\n").unwrap();
    let source = dir.path().join("source.md");
    let text = "\u{feff}[Label](<202611071530%20Old.md#part> \"title\")\r\n[[202611071530 Old|Stable]]\n[[202611071530 Old.md#part|Alias]]\r\n`202611071530 Old.md`\n";
    fs::write(&source, text).unwrap();
    let cp = checkpoint(vec![]);
    let mut plan = prepare(&docs, &old, "202611071530 New.md", cp.clone(), None).unwrap();
    let candidates = spans(
        &plan,
        &[
            ("202611071530%20Old.md#part", false, false),
            ("202611071530 Old", true, false),
            ("202611071530 Old.md#part", true, false),
        ],
    );
    let preview = finalize(&mut plan, &docs, candidates).unwrap();
    assert!(preview.issues.is_empty(), "{:?}", preview.issues);
    assert_eq!(preview.files.len(), 1);
    assert_eq!(fs::read_to_string(&source).unwrap(), text);
    assert!(old.exists());
    let journal = dir.path().join("private/rename.json");
    let session = dir.path().join("private/session.json");
    let begun = begin(&plan, &docs, cp, true, &journal, &session).unwrap();
    assert_eq!(begun.pending, 1);
    assert!(!old.exists());
    assert!(plan.to.exists());
    assert_eq!(fs::read_to_string(&source).unwrap(), text);
    let result = step(&docs, &journal, &plan.token).unwrap();
    assert!(result.error.is_none(), "{:?}", result.error);
    assert_eq!(result.pending, 0);
    let after = fs::read_to_string(&source).unwrap();
    assert_eq!(
        after,
        text.replace("202611071530%20Old.md#part", "202611071530%20New.md#part")
            .replace(
                "[[202611071530 Old.md#part|Alias]]",
                "[[202611071530%20New.md#part|Alias]]"
            )
    );
    let record = load(&journal).unwrap().unwrap();
    assert!(record.steps[0].replacement.is_some());
}
#[test]
fn unsaved_sources_get_editor_patches_and_durable_drafts_without_disk_writes() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("Old.md");
    fs::write(&old, "# Old").unwrap();
    let source = dir.path().join("source.md");
    fs::write(&source, "on disk").unwrap();
    let id = docs
        .restore_recovery(
            Some((source.clone(), Some(b"on disk".to_vec()))),
            "unsaved [[Old]]",
            true,
        )
        .unwrap()
        .0;
    let cp = checkpoint(vec![(id, "unsaved [[Old]]".into(), true)]);
    let mut plan = prepare(&docs, &old, "New.md", cp.clone(), None).unwrap();
    let candidates = spans(&plan, &[("Old", true, false)]);
    let preview = finalize(&mut plan, &docs, candidates).unwrap();
    assert!(preview.issues.is_empty());
    assert!(preview.files[0].editor);
    let journal = dir.path().join("private/rename.json");
    let result = begin(
        &plan,
        &docs,
        cp,
        true,
        &journal,
        &dir.path().join("private/session.json"),
    )
    .unwrap();
    assert_eq!(result.patches.len(), 1);
    assert_eq!(result.patches[0].edits[0].insert, "New|Old");
    assert_eq!(fs::read_to_string(source).unwrap(), "on disk");
    let record = load(&journal).unwrap().unwrap();
    assert_eq!(record.after.tabs[0].contents, "unsaved [[New|Old]]");
    assert!(record.after.tabs[0].dirty);
}
#[test]
fn stale_source_or_new_destination_prevents_all_mutations() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("Old.md");
    fs::write(&old, "old").unwrap();
    let source = dir.path().join("source.md");
    fs::write(&source, "[[Old]]").unwrap();
    let cp = checkpoint(vec![]);
    let mut plan = prepare(&docs, &old, "New.md", cp.clone(), None).unwrap();
    let candidates = spans(&plan, &[("Old", true, false)]);
    finalize(&mut plan, &docs, candidates).unwrap();
    fs::write(&source, "outside edit").unwrap();
    let journal = dir.path().join("private/rename.json");
    let session = dir.path().join("private/session.json");
    assert!(begin(&plan, &docs, cp.clone(), true, &journal, &session).is_err());
    assert!(old.exists());
    assert!(!journal.exists());
    fs::write(&source, "[[Old]]").unwrap();
    fs::write(&plan.to, "keep").unwrap();
    assert!(begin(&plan, &docs, cp, true, &journal, &session).is_err());
    assert_eq!(fs::read_to_string(&plan.to).unwrap(), "keep");
    assert!(old.exists());
}
#[test]
fn rename_only_leaves_links_untouched_and_partial_failures_stop_before_pending_files() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("Old.md");
    fs::write(&old, "old").unwrap();
    let a = dir.path().join("a.md");
    let b = dir.path().join("b.md");
    fs::write(&a, "[[Old]]").unwrap();
    fs::write(&b, "[[Old]]").unwrap();
    let cp = checkpoint(vec![]);
    let mut plan = prepare(&docs, &old, "New.md", cp.clone(), None).unwrap();
    let candidates = spans(&plan, &[("Old", true, false)]);
    finalize(&mut plan, &docs, candidates).unwrap();
    let journal = dir.path().join("private/rename.json");
    let session = dir.path().join("private/session.json");
    let result = begin(&plan, &docs, cp, true, &journal, &session).unwrap();
    assert_eq!(result.pending, 2);
    fs::write(&a, "external new text").unwrap();
    let result = step(&docs, &journal, &plan.token).unwrap();
    assert!(result.error.is_some());
    assert_eq!(result.pending, 2);
    assert_eq!(fs::read_to_string(&b).unwrap(), "[[Old]]");
    // Rename Only is independently permitted despite a blocked update scan.
    let another = dir.path().join("Another.md");
    fs::write(&another, "another").unwrap();
    let mut only = prepare(&docs, &another, "Renamed.md", checkpoint(vec![]), None).unwrap();
    only.issues.push("blocked".into());
    begin(
        &only,
        &docs,
        checkpoint(vec![]),
        false,
        &dir.path().join("private/only.json"),
        &session,
    )
    .unwrap();
    assert_eq!(fs::read_to_string(b).unwrap(), "[[Old]]");
}
#[test]
fn opening_a_source_between_steps_stops_disk_updates() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("Old.md");
    let source = dir.path().join("source.md");
    fs::write(&old, "target").unwrap();
    fs::write(&source, "[[Old]]").unwrap();
    let cp = checkpoint(vec![]);
    let mut plan = prepare(&docs, &old, "New.md", cp.clone(), None).unwrap();
    let candidates = spans(&plan, &[("Old", true, false)]);
    finalize(&mut plan, &docs, candidates).unwrap();
    let journal = dir.path().join("private/rename.json");
    begin(
        &plan,
        &docs,
        cp,
        true,
        &journal,
        &dir.path().join("private/session.json"),
    )
    .unwrap();
    docs.restore_recovery(
        Some((source.clone(), Some(b"[[Old]]".to_vec()))),
        "draft [[Old]]",
        true,
    )
    .unwrap();
    let result = step(&docs, &journal, &plan.token).unwrap();
    assert!(result.error.unwrap().contains("Open tabs changed"));
    assert_eq!(result.pending, 1);
    assert_eq!(fs::read_to_string(source).unwrap(), "[[Old]]");
    assert!(plan.to.exists());
}
#[test]
fn fresh_retry_preserves_outside_edits_and_does_not_repeat_completed_writes() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("Old.md");
    let a = dir.path().join("a.md");
    let b = dir.path().join("b.md");
    fs::write(&old, "target").unwrap();
    fs::write(&a, "[[Old]]").unwrap();
    fs::write(&b, "[[Old]]").unwrap();
    let cp = checkpoint(vec![]);
    let mut plan = prepare(&docs, &old, "New.md", cp.clone(), None).unwrap();
    let candidates = spans(&plan, &[("Old", true, false)]);
    finalize(&mut plan, &docs, candidates).unwrap();
    let journal = dir.path().join("private/rename.json");
    let session = dir.path().join("private/session.json");
    begin(&plan, &docs, cp.clone(), true, &journal, &session).unwrap();
    assert_eq!(step(&docs, &journal, &plan.token).unwrap().written, 1);
    let completed_identity = identity(&a).unwrap();
    fs::write(&b, "outside edit\n[[Old]]").unwrap();
    assert!(step(&docs, &journal, &plan.token).unwrap().error.is_some());
    let record = load(&journal).unwrap().unwrap();
    let mut retry = prepare(&docs, &record.to, "New.md", cp.clone(), Some(&record)).unwrap();
    let candidates = spans(&retry, &[("Old", true, false)]);
    let preview = finalize(&mut retry, &docs, candidates).unwrap();
    assert!(preview.issues.is_empty(), "{:?}", preview.issues);
    assert_eq!(preview.files.len(), 1);
    assert!(preview.files[0].path.ends_with("b.md"));
    begin(&retry, &docs, cp, true, &journal, &session).unwrap();
    let result = step(&docs, &journal, &retry.token).unwrap();
    assert!(result.error.is_none());
    assert_eq!(result.pending, 0);
    assert_eq!(identity(&a).unwrap(), completed_identity);
    assert_eq!(fs::read_to_string(&a).unwrap(), "[[New|Old]]");
    assert_eq!(fs::read_to_string(&b).unwrap(), "outside edit\n[[New|Old]]");
}
#[test]
fn references_are_rewritten_once_and_unlocated_links_block_bulk_apply() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("Old.md");
    fs::write(&old, "").unwrap();
    fs::write(
        dir.path().join("source.md"),
        "[A][ref] [B][ref]\n\n[ref]: Old.md \"title\"\n",
    )
    .unwrap();
    let mut plan = prepare(&docs, &old, "New.md", checkpoint(vec![]), None).unwrap();
    let preview = finalize(
        &mut plan,
        &docs,
        vec![
            Candidates {
                key: 0,
                spans: vec![],
            },
            Candidates {
                key: 1,
                spans: vec![],
            },
        ],
    )
    .unwrap();
    assert!(!preview.issues.is_empty());
    let mut plan = prepare(&docs, &old, "New.md", checkpoint(vec![]), None).unwrap();
    let candidates = spans(&plan, &[("Old.md", false, true)]);
    let preview = finalize(&mut plan, &docs, candidates).unwrap();
    assert!(preview.issues.is_empty(), "{:?}", preview.issues);
    assert_eq!(preview.files[0].edits.len(), 1);
    assert!(prepare(&docs, &old, "202611071530 New.md", checkpoint(vec![]), None).is_ok());
    let id = dir.path().join("202611071530 ID.md");
    fs::write(&id, "").unwrap();
    assert!(prepare(&docs, &id, "Different.md", checkpoint(vec![]), None).is_err());
}

#[test]
fn table_wiki_links_escape_added_pipes_and_preserve_existing_table_aliases() {
    let dir = tempfile::tempdir().unwrap();
    let docs = setup(dir.path());
    let old = dir.path().join("Release v1.2.md");
    fs::write(&old, "# Release\n").unwrap();
    let source = dir.path().join("source.md");
    let text = "| First | Second |\n| --- | --- |\n| [[Release v1.2]] | a\\|b [[Release v1.2\\|Notes]] |\n";
    fs::write(&source, text).unwrap();
    let cp = checkpoint(vec![]);
    let mut plan = prepare(&docs, &old, "Release v1.3", cp.clone(), None).unwrap();
    let candidates = plan
        .sources
        .iter()
        .map(|s| {
            let mut found = Vec::new();
            let needle = "Release v1.2";
            let mut start = 0;
            while let Some(pos) = s.text[start..].find(needle) {
                let from = start + pos;
                let to = from + needle.len();
                found.push(Span {
                    from: s.text[..from].encode_utf16().count(),
                    to: s.text[..to].encode_utf16().count(),
                    wiki: true,
                    reference: false,
                });
                start = to;
            }
            Candidates {
                key: s.key,
                spans: found,
            }
        })
        .collect();
    let preview = finalize(&mut plan, &docs, candidates).unwrap();
    assert!(preview.issues.is_empty(), "{:?}", preview.issues);
    assert_eq!(preview.files.len(), 1);
    let journal = dir.path().join("private/rename.json");
    let session = dir.path().join("private/session.json");
    begin(&plan, &docs, cp, true, &journal, &session).unwrap();
    let result = step(&docs, &journal, &plan.token).unwrap();
    assert!(result.error.is_none(), "{:?}", result.error);
    assert_eq!(result.pending, 0);
    assert_eq!(
        fs::read_to_string(&source).unwrap(),
        "| First | Second |\n| --- | --- |\n| [[Release%20v1.3\\|Release v1.2]] | a\\|b [[Release%20v1.3\\|Notes]] |\n"
    );
}

#[test]
fn cr_only_front_matter_is_excluded_by_rename_guards() {
    let text = "---\rtitle: [[Old]]\r---\r[[Old]]\r";
    let (allowed, excluded) = guards(text);
    assert_eq!(allowed.len(), 1);
    let fm_from = text.find("Old").unwrap();
    let body_from = text.rfind("Old").unwrap();
    let fm_span = Span {
        from: text[..fm_from].encode_utf16().count(),
        to: text[..fm_from + 3].encode_utf16().count(),
        wiki: true,
        reference: false,
    };
    let body_span = Span {
        from: text[..body_from].encode_utf16().count(),
        to: text[..body_from + 3].encode_utf16().count(),
        wiki: true,
        reference: false,
    };
    assert!(
        allowed_span(
            text,
            &fm_span,
            fm_from,
            fm_from + 3,
            "Old",
            &allowed,
            &excluded
        )
        .is_none()
    );
    assert_eq!(
        allowed_span(
            text,
            &body_span,
            body_from,
            body_from + 3,
            "Old",
            &allowed,
            &excluded
        ),
        Some(false)
    );
}
