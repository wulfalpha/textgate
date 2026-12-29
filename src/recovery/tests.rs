use super::*;

fn tab(document: DocumentId, contents: &str, dirty: bool) -> CheckpointTab {
    CheckpointTab {
        document,
        contents: contents.into(),
        dirty,
        anchor: 2,
        head: 4,
    }
}
fn named(documents: &Documents, path: &Path) -> DocumentId {
    documents
        .restore_recovery(Some((path.to_path_buf(), None)), "", false)
        .unwrap()
        .0
}

#[test]
fn duplicate_clean_tabs_do_not_abort_restoring_other_drafts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, "saved").unwrap();
    let documents = Documents::default();
    let file = named(&documents, &path);
    let draft = documents.restore_recovery(None, "", false).unwrap().0;
    let session = capture(
        &documents,
        Checkpoint {
            tabs: vec![
                tab(file, "saved", false),
                tab(file, "saved", false),
                tab(draft, "unsaved", true),
            ],
            active: 2,
            closed: false,
        },
    )
    .unwrap();
    let restored = restore(&Documents::default(), session).unwrap();
    assert_eq!(restored.tabs.len(), 2);
    assert_eq!(restored.active, 1);
    assert_eq!(restored.tabs[1].contents, "unsaved");
    assert!(restored.tabs[1].dirty);
    assert_eq!(restored.warnings.len(), 1);
}

#[test]
fn checkpoint_round_trip_preserves_drafts_order_selection_and_bom_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"original\r\n").unwrap();
    let documents = Documents::default();
    let file = named(&documents, &path);
    let untitled = documents.restore_recovery(None, "", false).unwrap().0;
    let draft = "\u{feff}# Café\r\n\nlast\rno final newline";
    let session = capture(
        &documents,
        Checkpoint {
            tabs: vec![tab(file, draft, true), tab(untitled, "new draft", true)],
            active: 1,
            closed: false,
        },
    )
    .unwrap();
    let cache = dir.path().join("recovery/session.json");
    store(&cache, &session).unwrap();
    let restored = restore(&Documents::default(), load(&cache).unwrap().unwrap()).unwrap();
    assert!(restored.interrupted);
    assert_eq!(restored.active, 1);
    assert_eq!(restored.tabs.len(), 2);
    assert_eq!(restored.tabs[0].contents.as_bytes(), draft.as_bytes());
    assert_eq!(restored.tabs[0].path.as_deref(), path.to_str());
    assert!(restored.tabs.iter().all(|tab| tab.dirty));
    assert_eq!((restored.tabs[0].anchor, restored.tabs[0].head), (2, 4));
    assert_eq!(restored.tabs[1].contents, "new draft");
    assert_eq!(restored.tabs[1].path, None);
    assert_eq!(
        fs::read(&path).unwrap(),
        b"original\r\n",
        "checkpointing and restoration never save source files"
    );
}

#[test]
fn a_clean_quit_removes_discarded_text_and_reopens_named_files_from_disk() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"saved text").unwrap();
    let documents = Documents::default();
    let file = named(&documents, &path);
    let untitled = documents.restore_recovery(None, "", false).unwrap().0;
    let session = capture(
        &documents,
        Checkpoint {
            tabs: vec![
                tab(untitled, "secret unnamed", true),
                tab(file, "secret named", true),
            ],
            active: 1,
            closed: true,
        },
    )
    .unwrap();
    let encoded = serde_json::to_string(&session).unwrap();
    assert!(!encoded.contains("secret"));
    assert_eq!(session.tabs.len(), 1);
    assert_eq!(session.active, 0);
    assert_eq!(
        session.tabs[0].original.as_ref().unwrap().1,
        Some(Vec::new())
    );
    fs::write(&path, b"changed after quit").unwrap();
    let restored = restore(&Documents::default(), session).unwrap();
    assert!(!restored.interrupted);
    assert_eq!(restored.tabs[0].contents, "changed after quit");
    assert!(!restored.tabs[0].dirty);
    let empty = capture(
        &documents,
        Checkpoint {
            tabs: vec![],
            active: 0,
            closed: false,
        },
    )
    .unwrap();
    assert!(
        empty.tabs.is_empty(),
        "closing tabs can replace the previous session with an empty checkpoint"
    );
}

#[test]
fn failed_writes_leave_the_previous_private_checkpoint_intact() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recovery/session.json");
    let session = Session {
        version: VERSION,
        tabs: vec![],
        active: 0,
        closed: false,
    };
    store(&path, &session).unwrap();
    let before = fs::read(&path).unwrap();
    let failure = store_with(&path, &session, |file, _| {
        file.write_all(b"partial write")?;
        Err(io::Error::other("simulated disk-full error"))
    });
    assert!(failure.is_err());
    assert_eq!(fs::read(&path).unwrap(), before);
    assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(path.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
}

#[test]
fn corrupt_unknown_relative_and_oversized_data_is_not_modified() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.json");
    for bytes in [
        b"{broken".to_vec(),
        serde_json::to_vec(&Session {
            version: 99,
            tabs: vec![],
            active: 0,
            closed: false,
        })
        .unwrap(),
        serde_json::to_vec(&Session {
            version: VERSION,
            tabs: vec![StoredTab {
                original: Some(("relative.md".into(), None)),
                contents: "draft".into(),
                dirty: true,
                anchor: 0,
                head: 0,
            }],
            active: 0,
            closed: false,
        })
        .unwrap(),
    ] {
        fs::write(&path, &bytes).unwrap();
        assert!(load(&path).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
    fs::File::create(&path)
        .unwrap()
        .set_len(MAX_BYTES + 1)
        .unwrap();
    assert!(load(&path).unwrap_err().contains("64 MiB"));
    assert_eq!(fs::metadata(&path).unwrap().len(), MAX_BYTES + 1);
}

#[test]
fn unknown_handles_cannot_nominate_recovery_paths_and_missing_clean_tabs_do_not_block_drafts() {
    let documents = Documents::default();
    assert!(
        capture(
            &documents,
            Checkpoint {
                tabs: vec![tab(999, "draft", true)],
                active: 0,
                closed: false
            }
        )
        .is_err()
    );
    assert!(
        serde_json::from_str::<CheckpointTab>(
            r#"{"document":1,"contents":"x","dirty":true,"anchor":0,"head":0,"path":"/arbitrary"}"#
        )
        .is_err()
    );
    let dir = tempfile::tempdir().unwrap();
    let session = Session {
        version: VERSION,
        tabs: vec![
            StoredTab {
                original: Some((dir.path().join("gone.md"), Some(vec![]))),
                contents: String::new(),
                dirty: false,
                anchor: 0,
                head: 0,
            },
            StoredTab {
                original: None,
                contents: "keep this".into(),
                dirty: true,
                anchor: 0,
                head: 0,
            },
        ],
        active: 1,
        closed: false,
    };
    let restored = restore(&documents, session).unwrap();
    assert_eq!(restored.tabs.len(), 2);
    assert!(
        restored.tabs[0].dirty,
        "missing files in an interrupted session retain cached text"
    );
    assert_eq!(restored.tabs[1].contents, "keep this");
    assert_eq!(restored.active, 1);
    assert_eq!(restored.warnings.len(), 1);
}

#[test]
fn compact_encoding_avoids_clean_duplication_and_reads_legacy_byte_arrays() {
    let dir = tempfile::tempdir().unwrap();
    let clean_path = dir.path().join("clean.md");
    let dirty_path = dir.path().join("dirty.md");
    let body = "abcdefghij".repeat(10_000); // 100 KB
    fs::write(&clean_path, &body).unwrap();
    fs::write(&dirty_path, &body).unwrap();
    let documents = Documents::default();
    let clean_id = named(&documents, &clean_path);
    let dirty_id = named(&documents, &dirty_path);
    let session = capture(
        &documents,
        Checkpoint {
            tabs: vec![
                tab(clean_id, &body, false),
                tab(dirty_id, &format!("{body}!"), true),
            ],
            active: 0,
            closed: false,
        },
    )
    .unwrap();
    let encoded = serde_json::to_vec(&session).unwrap();
    // Clean tab stores text once (~100 KB); dirty tab stores text + base64 baseline (~233 KB).
    // Legacy JSON integer-array encoding would exceed 950 KB.
    assert!(
        encoded.len() < 400_000,
        "expected compact checkpoint, got {} bytes",
        encoded.len()
    );
    let decoded: Session = serde_json::from_slice(&encoded).unwrap();
    assert_eq!(decoded, session);

    // Legacy integer-array baseline from earlier versions still loads cleanly.
    let legacy = serde_json::json!({
        "version": VERSION,
        "tabs": [{
            "original": [dirty_path, [111, 108, 100]],
            "contents": "new",
            "dirty": true,
            "anchor": 0,
            "head": 0
        }],
        "active": 0,
        "closed": false
    });
    let parsed: Session = serde_json::from_value(legacy).unwrap();
    assert_eq!(
        parsed.tabs[0].original.as_ref().unwrap().1.as_deref(),
        Some(b"old".as_slice())
    );
}

#[cfg(unix)]
#[test]
fn failed_restore_closes_earlier_documents_so_they_do_not_leak_already_open() {
    let dir = tempfile::tempdir().unwrap();
    let link = dir.path().join("broken.md");
    std::os::unix::fs::symlink(dir.path().join("missing.md"), &link).unwrap();
    let session = Session {
        version: VERSION,
        tabs: vec![
            StoredTab {
                original: Some((link.clone(), Some(b"old".to_vec()))),
                contents: "draft".into(),
                dirty: true,
                anchor: 0,
                head: 0,
            },
            StoredTab {
                original: Some((link.clone(), Some(b"old".to_vec()))),
                contents: "clean".into(),
                dirty: false,
                anchor: 0,
                head: 0,
            },
        ],
        active: 0,
        closed: false,
    };
    let documents = Documents::default();
    assert!(restore(&documents, session).is_err());
    assert!(
        documents.named_documents().is_empty(),
        "partial restore must not leak open document slots"
    );
}
