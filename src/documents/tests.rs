use super::*;

#[test]
fn disk_checks_report_exact_changes_without_advancing_the_save_baseline() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"\xef\xbb\xbfhello\r\n").unwrap();
    let documents = Documents::default();
    let id = documents
        .restore_recovery(Some((path.clone(), None)), "", false)
        .unwrap()
        .0;
    assert!(!documents.disk_changes()[0].changed);
    fs::write(&path, b"\xef\xbb\xbfother\r\n").unwrap();
    assert_eq!(
        documents.disk_changes(),
        vec![DiskChange {
            document: id,
            changed: true,
            missing: false,
            error: None,
        }]
    );
    assert!(matches!(
        documents.save(id, &path, b"unsaved", SaveMode::Save),
        Err(SaveError::Conflict { missing: false })
    ));
    fs::remove_file(&path).unwrap();
    assert!(documents.disk_changes()[0].missing);
    assert!(matches!(
        documents.save(id, &path, b"unsaved", SaveMode::Save),
        Err(SaveError::Conflict { missing: true })
    ));
    documents.close(id);
    assert!(documents.disk_changes().is_empty());
    assert!(documents.watch_parents().is_empty());
}

#[test]
fn recovered_dirty_buffers_keep_the_old_baseline_and_detect_outside_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"outside edit").unwrap();
    let documents = Documents::default();
    let (id, _, recovered) = documents
        .restore_recovery(
            Some((path.clone(), Some(b"old disk bytes".to_vec()))),
            "unsaved buffer",
            true,
        )
        .unwrap();
    assert_eq!(recovered, b"unsaved buffer");
    assert!(matches!(
        documents.save(id, &path, b"unsaved buffer", SaveMode::Save),
        Err(SaveError::Conflict { missing: false })
    ));
    assert_eq!(fs::read(&path).unwrap(), b"outside edit");
    fs::remove_file(&path).unwrap();
    assert!(matches!(
        documents.save(id, &path, b"unsaved buffer", SaveMode::Save),
        Err(SaveError::Conflict { missing: true })
    ));
    assert!(!path.exists());
}

#[test]
fn restored_clean_tabs_use_a_fresh_baseline_and_missing_prepared_files_stay_absent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"new disk bytes").unwrap();
    let documents = Documents::default();
    let (id, _, bytes) = documents
        .restore_recovery(
            Some((path.clone(), Some(b"old disk bytes".to_vec()))),
            "old disk bytes",
            false,
        )
        .unwrap();
    assert_eq!(bytes, b"new disk bytes");
    documents
        .save(id, &path, b"explicit save", SaveMode::Save)
        .unwrap();
    let missing = dir.path().join("new.md");
    let (id, _, bytes) = documents
        .restore_recovery(Some((missing.clone(), None)), "", false)
        .unwrap();
    assert!(bytes.is_empty() && !missing.exists());
    documents
        .save(id, &missing, b"created on Save", SaveMode::Save)
        .unwrap();
    assert_eq!(fs::read(&missing).unwrap(), b"created on Save");
}

#[test]
fn saves_exact_bytes_and_detects_same_size_changes_and_deletion() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    let original = b"\xef\xbb\xbfhello\r\n";
    save(&path, original, None).unwrap();
    assert_eq!(fs::read(&path).unwrap(), original);
    fs::write(&path, b"\xef\xbb\xbfother\r\n").unwrap();
    assert!(matches!(
        save(&path, b"edited", Some(original)),
        Err(SaveError::Conflict { missing: false })
    ));
    assert_eq!(fs::read(&path).unwrap(), b"\xef\xbb\xbfother\r\n");
    fs::remove_file(&path).unwrap();
    assert!(matches!(
        save(&path, b"edited", Some(original)),
        Err(SaveError::Conflict { missing: true })
    ));
    assert!(!path.exists());
    save(&path, b"edited", None).unwrap();
    save(&path, b"next", Some(b"edited")).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"next");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn refuses_unexpected_existing_files_and_invalid_destinations() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"keep").unwrap();
    assert!(matches!(
        save(&path, b"new", None),
        Err(SaveError::Conflict { .. })
    ));
    assert!(save(dir.path(), b"new", None).is_err());
    assert!(save(&dir.path().join("missing/notes.md"), b"new", None).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"keep");
}

#[test]
fn failed_partial_write_preserves_original_and_cleans_temporary_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"original").unwrap();
    let result = save_with(&path, Some(b"original"), |file| {
        file.write_all(b"partial")?;
        Err(io::Error::other("simulated disk full"))
    });
    assert!(matches!(result, Err(SaveError::Io { .. })));
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn external_edit_during_temporary_write_is_not_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"original").unwrap();
    let result = save_with(&path, Some(b"original"), |file| {
        file.write_all(b"editor")?;
        fs::write(&path, b"external")
    });
    assert!(matches!(result, Err(SaveError::Conflict { .. })));
    assert_eq!(fs::read(&path).unwrap(), b"external");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn documents_keep_the_baseline_and_require_approval_for_outside_edits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"\xef\xbb\xbfold\r\n").unwrap();
    let documents = Documents::default();
    let doc = documents.create();
    assert!(
        documents.open(doc, &path).is_err(),
        "not chosen in a dialog"
    );
    documents.grant(&path);
    assert_eq!(documents.open(doc, &path).unwrap(), b"\xef\xbb\xbfold\r\n");
    // Saving before the editor keeps the opened document has no baseline.
    assert!(documents.save(doc, &path, b"x", SaveMode::Save).is_err());
    documents.keep(doc, &path).unwrap();
    documents.save(doc, &path, b"one", SaveMode::Save).unwrap();
    documents.save(doc, &path, b"two", SaveMode::Save).unwrap();
    fs::write(&path, b"outside").unwrap();
    assert!(matches!(
        documents.save(doc, &path, b"three", SaveMode::Save),
        Err(SaveError::Conflict { missing: false })
    ));
    // A newer outside edit after the prompt is not covered by the approval.
    fs::write(&path, b"newer").unwrap();
    assert!(matches!(
        documents.save(doc, &path, b"three", SaveMode::Overwrite),
        Err(SaveError::Conflict { .. })
    ));
    documents
        .save(doc, &path, b"three", SaveMode::Overwrite)
        .unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"three");
    fs::remove_file(&path).unwrap();
    assert!(matches!(
        documents.save(doc, &path, b"four", SaveMode::Save),
        Err(SaveError::Conflict { missing: true })
    ));
    documents
        .save(doc, &path, b"four", SaveMode::Overwrite)
        .unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"four");
}

#[test]
fn each_document_keeps_its_own_baseline() {
    let dir = tempfile::tempdir().unwrap();
    let [first, second] = ["a.md", "b.md"].map(|name| dir.path().join(name));
    let documents = Documents::default();
    let [a, b] = [documents.create(), documents.create()];
    assert_ne!(a, b);
    for (doc, path) in [(a, &first), (b, &second)] {
        fs::write(path, b"old").unwrap();
        documents.grant(path);
        documents.open(doc, path).unwrap();
        documents.keep(doc, path).unwrap();
    }
    // A conflict, and approval to overwrite, in one tab leave the other alone.
    fs::write(&first, b"outside").unwrap();
    assert!(matches!(
        documents.save(a, &first, b"mine", SaveMode::Save),
        Err(SaveError::Conflict { .. })
    ));
    documents
        .save(b, &second, b"saved", SaveMode::Save)
        .unwrap();
    assert!(
        documents
            .save(b, &second, b"x", SaveMode::Overwrite)
            .is_err()
    );
    documents
        .save(a, &first, b"mine", SaveMode::Overwrite)
        .unwrap();
    assert_eq!(fs::read(&first).unwrap(), b"mine");
    assert_eq!(fs::read(&second).unwrap(), b"saved");
    // A closed document is forgotten; its id is not reused.
    documents.close(a);
    assert!(documents.save(a, &first, b"late", SaveMode::Save).is_err());
    assert!(documents.open(a, &first).is_err());
    assert!(documents.create() > b);
}

#[cfg(unix)]
#[test]
fn a_file_belongs_to_one_document_under_any_path() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real");
    fs::create_dir(&real).unwrap();
    let file = real.join("notes.md");
    fs::write(&file, b"old").unwrap();
    let folder = dir.path().join("folder");
    symlink(&real, &folder).unwrap();
    let through_folder = folder.join("notes.md");
    let documents = Documents::default();
    let [a, b] = [documents.create(), documents.create()];
    for path in [&file, &through_folder] {
        documents.grant(path);
    }
    documents.open(a, &file).unwrap();
    documents.keep(a, &file).unwrap();
    // Reopening in the same document is fine; another document is told which has it.
    documents.open(a, &file).unwrap();
    assert!(matches!(
        documents.open(b, &through_folder),
        Err(SaveError::AlreadyOpen { document, .. }) if document == a
    ));
    // Save As onto it from another document is refused and changes nothing.
    assert!(matches!(
        documents.save(b, &through_folder, b"other", SaveMode::Replace),
        Err(SaveError::AlreadyOpen { document, .. }) if document == a
    ));
    assert_eq!(fs::read(&file).unwrap(), b"old");
    // Once the first document closes, the file is free.
    documents.close(a);
    documents.open(b, &through_folder).unwrap();
    documents.keep(b, &through_folder).unwrap();
    documents
        .save(b, &through_folder, b"new", SaveMode::Save)
        .unwrap();
    assert_eq!(fs::read(&file).unwrap(), b"new");
}

#[test]
fn opening_is_checked_again_when_kept_and_saving_claims_new_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"old").unwrap();
    let documents = Documents::default();
    let [a, b, c] = [documents.create(), documents.create(), documents.create()];
    documents.grant(&path);
    // Both read the file before either shows it; only the first to keep it wins.
    documents.open(a, &path).unwrap();
    documents.open(b, &path).unwrap();
    documents.keep(b, &path).unwrap();
    assert!(matches!(
        documents.keep(a, &path),
        Err(SaveError::AlreadyOpen { document, .. }) if document == b
    ));
    assert!(documents.save(a, &path, b"x", SaveMode::Save).is_err());
    // An untitled document saved to a new file now holds that file.
    let created = dir.path().join("new.md");
    documents.grant(&created);
    documents
        .save(c, &created, b"new", SaveMode::Replace)
        .unwrap();
    assert!(matches!(
        documents.open(a, &created),
        Err(SaveError::AlreadyOpen { document, .. }) if document == c
    ));
}

#[cfg(unix)]
#[test]
fn files_inside_the_open_folder_need_no_grant_and_links_cannot_escape_it() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    let outside = dir.path().join("outside");
    fs::create_dir_all(notes.join("sub")).unwrap();
    fs::create_dir(&outside).unwrap();
    let inside = notes.join("sub/a.md");
    fs::write(&inside, b"old").unwrap();
    fs::write(outside.join("secret.md"), b"secret").unwrap();
    symlink(&outside, notes.join("escape")).unwrap();
    let documents = Documents::default();
    let doc = documents.create();
    assert!(
        documents.open(doc, &inside).is_err(),
        "no folder is open yet"
    );
    documents.set_root(Some(Root::new(&notes).unwrap()));
    assert_eq!(documents.open(doc, &inside).unwrap(), b"old");
    documents.keep(doc, &inside).unwrap();
    documents
        .save(doc, &inside, b"new", SaveMode::Save)
        .unwrap();
    assert_eq!(fs::read(&inside).unwrap(), b"new");
    // A new file inside the folder is created on its first save.
    let created = notes.join("new.md");
    let other = documents.create();
    documents.open_with(other, &created, true).unwrap();
    documents.keep(other, &created).unwrap();
    documents
        .save(other, &created, b"first", SaveMode::Save)
        .unwrap();
    assert_eq!(fs::read(&created).unwrap(), b"first");
    // Nothing outside it, through a link or `..`, is reachable.
    let third = documents.create();
    for path in [
        notes.join("escape/secret.md"),
        notes.join("sub/../../outside/secret.md"),
        outside.join("secret.md"),
    ] {
        assert!(documents.open(third, &path).is_err(), "{path:?}");
        assert!(
            documents
                .save(third, &path, b"x", SaveMode::Replace)
                .is_err()
        );
    }
    assert_eq!(fs::read(outside.join("secret.md")).unwrap(), b"secret");
    // Closing the folder withdraws access to files no tab has opened, while
    // open tabs can still save.
    documents.set_root(None);
    documents
        .save(doc, &inside, b"later", SaveMode::Save)
        .unwrap();
    documents
        .save(other, &created, b"second", SaveMode::Save)
        .unwrap();
    fs::write(notes.join("unopened.md"), b"x").unwrap();
    assert!(documents.open(third, &notes.join("unopened.md")).is_err());
}

#[test]
fn renames_never_replace_an_entry_that_appeared_after_the_check() {
    let dir = tempfile::tempdir().unwrap();
    let (a, b) = (dir.path().join("a.md"), dir.path().join("b.md"));
    fs::write(&a, "mine").unwrap();
    // Another program created b.md between the existence check and the rename.
    fs::write(&b, "theirs").unwrap();
    let error = rename_new(&a, &b, false).unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
    assert_eq!(fs::read_to_string(&a).unwrap(), "mine");
    assert_eq!(fs::read_to_string(&b).unwrap(), "theirs");
    // Folders too, including an empty one that a plain rename would replace.
    let (from, to) = (dir.path().join("from"), dir.path().join("to"));
    fs::create_dir(&from).unwrap();
    fs::create_dir(&to).unwrap();
    assert_eq!(
        rename_new(&from, &to, false).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
    assert!(from.is_dir() && to.is_dir());
    // Through Documents as well, which the file browser uses.
    let documents = Documents::default();
    assert_eq!(
        documents.rename(&a, &b, false).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read_to_string(&b).unwrap(), "theirs");
    // With the name free, it renames.
    let c = dir.path().join("c.md");
    rename_new(&a, &c, false).unwrap();
    assert_eq!(fs::read_to_string(&c).unwrap(), "mine");
    assert!(!a.exists());
}

#[test]
#[cfg(windows)]
fn a_stale_same_entry_check_cannot_enable_replacement_on_windows() {
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("from.md"), dir.path().join("to.md"));
    fs::write(&from, b"mine").unwrap();
    fs::write(&to, b"theirs").unwrap();
    // Even if the earlier check said "same", the native operation must
    // refuse a different entry now at the destination.
    assert!(rename_new(&from, &to, true).is_err());
    assert_eq!(fs::read(&from).unwrap(), b"mine");
    assert_eq!(fs::read(&to).unwrap(), b"theirs");
}

#[test]
fn case_only_renames_work_on_any_drive() {
    let dir = tempfile::tempdir().unwrap();
    let (lower, upper) = (dir.path().join("notes.md"), dir.path().join("Notes.md"));
    fs::write(&lower, "text").unwrap();
    // On a case-insensitive drive Notes.md already names this file.
    let same = fs::symlink_metadata(&upper).is_ok();
    rename_new(&lower, &upper, same).unwrap();
    let names: Vec<_> = fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(names, ["Notes.md"]);
}

#[test]
fn renamed_files_and_folders_take_their_documents_along() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    fs::create_dir_all(notes.join("old")).unwrap();
    let (a, b) = (notes.join("old/a.md"), notes.join("b.md"));
    fs::write(&a, b"a").unwrap();
    fs::write(&b, b"b").unwrap();
    let documents = Documents::default();
    documents.set_root(Some(Root::new(&notes).unwrap()));
    let (first, second, third) = (documents.create(), documents.create(), documents.create());
    for (doc, path) in [(first, &a), (second, &b)] {
        documents.open(doc, path).unwrap();
        documents.keep(doc, path).unwrap();
    }
    let moved = documents
        .rename(&notes.join("old"), &notes.join("new"), false)
        .unwrap();
    let a = notes.join("new/a.md");
    assert_eq!(moved, vec![(first, a.clone())]);
    documents.save(first, &a, b"a2", SaveMode::Save).unwrap();
    assert_eq!(fs::read(&a).unwrap(), b"a2");
    // The new name is the same file, so another tab cannot open it twice.
    assert!(
        matches!(documents.open(third, &a), Err(SaveError::AlreadyOpen { document, .. }) if document == first)
    );
    let c = notes.join("c.md");
    assert_eq!(
        documents.rename(&b, &c, false).unwrap(),
        vec![(second, c.clone())]
    );
    documents.save(second, &c, b"c", SaveMode::Save).unwrap();
    assert!(!b.exists());
    assert_eq!(documents.holding(&notes.join("new")).unwrap(), vec![first]);
    assert_eq!(documents.holding(&c).unwrap(), vec![second]);
    assert!(documents.holding(&notes.join("missing")).is_err());
}

#[cfg(unix)]
#[test]
fn a_tab_opened_through_a_linked_folder_follows_the_real_file() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    fs::create_dir_all(notes.join("work")).unwrap();
    std::os::unix::fs::symlink(notes.join("work"), notes.join("linked")).unwrap();
    fs::write(notes.join("work/a.md"), b"a").unwrap();
    let documents = Documents::default();
    documents.set_root(Some(Root::new(&notes).unwrap()));
    let doc = documents.create();
    let through = notes.join("linked/a.md");
    documents.open(doc, &through).unwrap();
    documents.keep(doc, &through).unwrap();
    let moved = documents
        .rename(&notes.join("work/a.md"), &notes.join("work/b.md"), false)
        .unwrap();
    let real = fs::canonicalize(notes.join("work/b.md")).unwrap();
    assert_eq!(moved, vec![(doc, real.clone())]);
    documents.save(doc, &real, b"b", SaveMode::Save).unwrap();
    assert_eq!(fs::read(notes.join("work/b.md")).unwrap(), b"b");
    // Renaming the link itself leaves the tab on the real file alone.
    documents
        .rename(&notes.join("linked"), &notes.join("linked2"), false)
        .unwrap();
    documents.save(doc, &real, b"c", SaveMode::Save).unwrap();
}

#[test]
fn native_grants_are_exact_and_missing_files_are_created_only_on_save() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new.md");
    let documents = Documents::default();
    let doc = documents.create();
    assert!(documents.open_with(doc, &path, true).is_err());
    documents.granter()(&path);
    assert!(documents.open(doc, &path).is_err());
    assert_eq!(documents.open_with(doc, &path, true).unwrap(), b"");
    assert!(!path.exists());
    documents.keep(doc, &path).unwrap();
    // Another program can create the file while the empty buffer is open.
    fs::write(&path, b"outside").unwrap();
    assert!(matches!(
        documents.save(doc, &path, b"mine", SaveMode::Save),
        Err(SaveError::Conflict { missing: false })
    ));
    assert_eq!(fs::read(&path).unwrap(), b"outside");
    documents
        .save(doc, &path, b"mine", SaveMode::Overwrite)
        .unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"mine");
    let other = dir.path().join("unselected.md");
    assert!(documents.open_with(doc, &other, true).is_err());
    let missing_parent = dir.path().join("missing/new.md");
    documents.granter()(&missing_parent);
    assert!(documents.open_with(doc, &missing_parent, true).is_err());
    let empty = dir.path().join("empty.md");
    documents.granter()(&empty);
    documents.open_with(doc, &empty, true).unwrap();
    documents.keep(doc, &empty).unwrap();
    documents
        .save(doc, &empty, b"first save", SaveMode::Save)
        .unwrap();
    assert_eq!(fs::read(&empty).unwrap(), b"first save");
}

#[test]
fn save_as_replaces_an_existing_destination_once_confirmed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("copy.md");
    fs::write(&path, b"existing").unwrap();
    let documents = Documents::default();
    let doc = documents.create();
    let grant = documents.granter();
    grant(&path);
    documents
        .save(doc, &path, b"copy", SaveMode::Replace)
        .unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"copy");
    let created = dir.path().join("new.md");
    documents.grant(&created);
    documents
        .save(doc, &created, b"new", SaveMode::Replace)
        .unwrap();
    assert_eq!(fs::read(&created).unwrap(), b"new");
}

#[cfg(unix)]
#[test]
fn links_save_through_to_their_target_and_hard_links_open_but_do_not_save() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real");
    fs::create_dir(&real).unwrap();
    let file = real.join("notes.md");
    fs::write(&file, b"old").unwrap();
    // A linked file, and a file reached through a linked folder.
    let link = dir.path().join("link.md");
    symlink(&file, &link).unwrap();
    let folder = dir.path().join("folder");
    symlink(&real, &folder).unwrap();
    let documents = Documents::default();
    let doc = documents.create();
    for path in [&link, &folder.join("notes.md")] {
        documents.grant(path);
        assert_eq!(documents.open(doc, path).unwrap(), fs::read(&file).unwrap());
        documents.keep(doc, path).unwrap();
        documents.save(doc, path, b"new", SaveMode::Save).unwrap();
        assert!(
            fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(fs::read(&file).unwrap(), b"new");
        fs::write(&file, b"old").unwrap();
    }
    let broken = dir.path().join("broken.md");
    symlink(dir.path().join("gone.md"), &broken).unwrap();
    documents.grant(&broken);
    assert!(documents.open(doc, &broken).is_err());

    let hard = dir.path().join("hard.md");
    fs::hard_link(&file, &hard).unwrap();
    documents.grant(&hard);
    assert_eq!(documents.open(doc, &hard).unwrap(), b"old");
    documents.keep(doc, &hard).unwrap();
    assert!(documents.save(doc, &hard, b"bad", SaveMode::Save).is_err());
    assert_eq!(fs::read(&file).unwrap(), b"old");
}

// Read the umask without setting it, which would race other tests. Linux
// reports it in /proc; elsewhere assume the common default.
#[cfg(unix)]
fn process_umask() -> u32 {
    let status = fs::read_to_string("/proc/self/status").unwrap_or_default();
    status
        .lines()
        .find_map(|line| line.strip_prefix("Umask:"))
        .and_then(|value| u32::from_str_radix(value.trim(), 8).ok())
        .unwrap_or(0o022)
}

#[cfg(unix)]
#[test]
fn preserves_permissions_and_rejects_readonly_files() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("notes.md");
    fs::write(&path, b"old").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
    save(&path, b"new", Some(b"old")).unwrap();
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o640
    );
    fs::set_permissions(&path, fs::Permissions::from_mode(0o440)).unwrap();
    assert!(save(&path, b"bad", Some(b"new")).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"new");
    // New files follow the umask rather than the private temporary file's 0600.
    let created = dir.path().join("created.md");
    save(&created, b"new", None).unwrap();
    let umask = process_umask();
    assert_eq!(
        fs::metadata(&created).unwrap().permissions().mode() & 0o777,
        0o666 & !umask
    );
}

#[test]
fn keep_refuses_when_opening_target_does_not_match() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a.md");
    let b = dir.path().join("b.md");
    fs::write(&a, b"a").unwrap();
    fs::write(&b, b"b").unwrap();
    let documents = Documents::default();
    documents.grant(&a);
    documents.grant(&b);
    let doc = documents.create();
    documents.open(doc, &a).unwrap();
    assert!(documents.keep(doc, &b).is_err());
    assert_eq!(documents.document_path(doc).unwrap(), None);
}

#[test]
fn workspace_blocks_hidden_dotfiles_and_ungranted_replace_saves() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("repo");
    fs::create_dir_all(root.join(".git/hooks")).unwrap();
    let hook = root.join(".git/hooks/pre-commit");
    let env_file = root.join(".env");
    let note = root.join("note.md");
    fs::write(&hook, b"#!/bin/sh").unwrap();
    fs::write(&env_file, b"SECRET=1").unwrap();
    fs::write(&note, b"original").unwrap();

    let documents = Documents::default();
    documents.set_root(Some(Root::new(&root).unwrap()));
    let doc = documents.create();

    // Hidden workspace entries cannot be opened or replaced via workspace membership.
    assert!(documents.open(doc, &hook).is_err());
    assert!(documents.open(doc, &env_file).is_err());
    assert!(
        documents
            .save(doc, &hook, b"evil", SaveMode::Replace)
            .is_err()
    );

    // Unopened workspace files cannot be overwritten via SaveMode::Replace without a native grant.
    assert!(
        documents
            .save(doc, &note, b"clobber", SaveMode::Replace)
            .is_err()
    );
    assert_eq!(fs::read(&note).unwrap(), b"original");

    // Explicit native grant (Open / Save As dialog) still permits both.
    documents.grant(&note);
    documents
        .save(doc, &note, b"confirmed", SaveMode::Replace)
        .unwrap();
    assert_eq!(fs::read(&note).unwrap(), b"confirmed");
    documents.grant(&env_file);
    assert_eq!(documents.open(doc, &env_file).unwrap(), b"SECRET=1");
}
