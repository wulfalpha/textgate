use super::*;
#[cfg(unix)]
use std::os::unix::fs::symlink;

#[cfg(unix)]
fn names(listing: &Listing) -> Vec<&str> {
    listing
        .entries
        .iter()
        .map(|entry| entry.name.as_str())
        .collect()
}

#[cfg(unix)]
#[test]
fn the_root_contains_only_paths_that_resolve_inside_it() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    let outside = dir.path().join("outside");
    fs::create_dir_all(notes.join("sub")).unwrap();
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("secret.md"), "x").unwrap();
    fs::write(notes.join("a.md"), "x").unwrap();
    symlink(&outside, notes.join("escape")).unwrap();
    symlink(outside.join("secret.md"), notes.join("secret.md")).unwrap();
    symlink(notes.join("sub"), notes.join("inner")).unwrap();
    let root = Root::new(&notes).unwrap();
    assert!(root.contains(&notes));
    assert!(root.contains(&notes.join("a.md")));
    assert!(
        root.contains(&notes.join("sub/new.md")),
        "a file not created yet"
    );
    assert!(
        root.contains(&notes.join("inner/new.md")),
        "a link that stays inside"
    );
    assert!(!root.contains(&notes.join("escape/secret.md")));
    assert!(!root.contains(&notes.join("secret.md")));
    assert!(!root.contains(&notes.join("sub/../a.md")), ".. is refused");
    assert!(!root.contains(&notes.join("../outside/secret.md")));
    assert!(!root.contains(&outside.join("secret.md")));
    assert!(
        !root.contains(Path::new("a.md")),
        "relative paths are refused"
    );
    assert!(!root.contains(&notes.join("missing/deeper/new.md")));
    assert!(
        Root::new(&notes.join("a.md")).is_err(),
        "a file is not a folder"
    );
}

#[cfg(unix)]
#[test]
fn listings_show_folders_then_markdown_and_text_in_natural_order() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    let outside = dir.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    for folder in ["Zeta", "alpha", ".git", "node_modules", "docs 10", "docs 2"] {
        fs::create_dir_all(notes.join(folder)).unwrap();
    }
    for file in [
        "note 10.md",
        "Note 2.MD",
        "b.markdown",
        "c.txt",
        "image.png",
        ".hidden.md",
        "README",
    ] {
        fs::write(notes.join(file), "x").unwrap();
    }
    fs::write(outside.join("away.md"), "x").unwrap();
    symlink(outside.join("away.md"), notes.join("away.md")).unwrap();
    symlink(notes.join("missing.md"), notes.join("broken.md")).unwrap();
    symlink(notes.join("c.txt"), notes.join("linked.txt")).unwrap();
    let root = Root::new(&notes).unwrap();
    let listing = list(&root, &notes, LIMIT).unwrap();
    assert_eq!(
        names(&listing),
        [
            "alpha",
            "docs 2",
            "docs 10",
            "Zeta",
            "b.markdown",
            "c.txt",
            "linked.txt",
            "Note 2.MD",
            "note 10.md"
        ]
    );
    assert_eq!(listing.omitted, 0);
    let alpha = &listing.entries[0];
    assert!(alpha.folder);
    assert_eq!(alpha.path, notes.join("alpha").to_str().unwrap());
    let limited = list(&root, &notes, 3).unwrap();
    assert_eq!(names(&limited), ["alpha", "docs 2", "docs 10"]);
    assert_eq!(limited.omitted, 6);
}

#[test]
fn natural_order_compares_numbers_by_value() {
    let mut names = vec!["a10", "a2", "a02b", "A1", "b", "a"];
    names.sort_by(|a, b| natural(a, b));
    assert_eq!(names, ["a", "A1", "a2", "a02b", "a10", "b"]);
}

#[test]
fn new_files_and_folders_are_created_inside_and_never_replace_anything() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    fs::create_dir(&notes).unwrap();
    let root = Root::new(&notes).unwrap();
    let file = create(&root, &notes, "  Ideas ", Kind::File).unwrap();
    assert_eq!(file, notes.join("Ideas.md"));
    assert_eq!(fs::read(&file).unwrap(), b"");
    for (name, expected) in [
        ("todo.txt", "todo.txt"),
        ("a.Markdown", "a.Markdown"),
        ("v1.2", "v1.2.md"),
        ("notes.org", "notes.org.md"),
    ] {
        assert_eq!(
            create(&root, &notes, name, Kind::File).unwrap(),
            notes.join(expected)
        );
    }
    let folder = create(&root, &notes, "Projects", Kind::Folder).unwrap();
    assert!(folder.is_dir());
    create(&root, &folder, "inside", Kind::File).unwrap();
    fs::write(&file, b"keep").unwrap();
    let error = create(&root, &notes, "Ideas", Kind::File).unwrap_err();
    assert_eq!(error, "Ideas.md already exists.");
    assert_eq!(fs::read(&file).unwrap(), b"keep");
    assert!(create(&root, &notes, "Projects", Kind::Folder).is_err());
    for name in [
        "",
        "  ",
        "a/b",
        "a\\b",
        ".hidden",
        "..",
        "what?",
        "a:b",
        "end.",
        "tab\there",
    ] {
        assert!(create(&root, &notes, name, Kind::File).is_err(), "{name:?}");
    }
    assert!(create(&root, dir.path(), "outside", Kind::File).is_err());
    assert!(!dir.path().join("outside.md").exists());
    assert!(create(&root, &notes.join("missing"), "x", Kind::File).is_err());
}

#[test]
fn case_distinct_files_are_never_treated_as_the_same_entry() {
    let dir = tempfile::tempdir().unwrap();
    #[cfg(windows)]
    {
        // Opt in where supported; ordinary Windows folders ignore case.
        let _ = std::process::Command::new("fsutil")
            .args(["file", "setCaseSensitiveInfo"])
            .arg(dir.path())
            .arg("enable")
            .output();
    }
    let (lower, upper) = (dir.path().join("a.md"), dir.path().join("A.md"));
    fs::write(&lower, b"lower").unwrap();
    let file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&upper);
    match file {
        Ok(file) => drop(file),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            eprintln!("case-distinct entry check requires a case-sensitive file system");
            return;
        }
        Err(error) => panic!("{error}"),
    }
    fs::write(&upper, b"upper").unwrap();
    assert!(!same_entry(&lower, &upper));
    let root = Root::new(dir.path()).unwrap();
    assert!(rename(&Documents::default(), &root, &lower, "A.md").is_err());
    assert_eq!(fs::read(&lower).unwrap(), b"lower");
    assert_eq!(fs::read(&upper).unwrap(), b"upper");
}

#[test]
fn renaming_keeps_extensions_refuses_replacing_and_stays_inside() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    fs::create_dir_all(notes.join("folder")).unwrap();
    for name in ["a.md", "b.txt", "taken.md"] {
        fs::write(notes.join(name), name).unwrap();
    }
    fs::write(dir.path().join("outside.md"), b"x").unwrap();
    let root = Root::new(&notes).unwrap();
    let documents = Documents::default();
    let named = |path: &str, name: &str| {
        rename(&documents, &root, &notes.join(path), name).map(|renamed| renamed.path)
    };
    let path = |name: &str| notes.join(name).to_str().unwrap().to_owned();
    assert_eq!(named("a.md", "ideas"), Ok(path("ideas.md")));
    assert_eq!(named("b.txt", "list"), Ok(path("list.txt")));
    assert_eq!(named("list.txt", "list.md"), Ok(path("list.md")));
    assert_eq!(named("folder", "Projects v2"), Ok(path("Projects v2")));
    assert_eq!(
        named("ideas.md", "ideas"),
        Ok(path("ideas.md")),
        "unchanged"
    );
    assert_eq!(
        named("ideas.md", "Ideas"),
        Ok(path("Ideas.md")),
        "case only"
    );
    assert_eq!(
        named("Ideas.md", "taken"),
        Err("taken.md already exists.".into())
    );
    assert_eq!(fs::read(notes.join("taken.md")).unwrap(), b"taken.md");
    assert!(named("Ideas.md", "a/b").is_err());
    assert!(named("missing.md", "x").is_err());
    assert!(rename(&documents, &root, &dir.path().join("outside.md"), "y").is_err());
    assert!(rename(&documents, &root, &notes, "renamed").is_err());
    assert!(notes.is_dir());
}

#[test]
fn trashing_refuses_the_workspace_and_anything_outside() {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("notes");
    fs::create_dir(&notes).unwrap();
    fs::write(dir.path().join("outside.md"), b"x").unwrap();
    let root = Root::new(&notes).unwrap();
    let documents = Documents::default();
    // Checked before the trash is touched, so these never reach it.
    assert!(trash_entry_in(&documents, &root, &notes).is_err());
    assert!(trash_entry_in(&documents, &root, &dir.path().join("outside.md")).is_err());
    assert!(trash_entry_in(&documents, &root, &notes.join("missing.md")).is_err());
    assert!(notes.is_dir() && dir.path().join("outside.md").exists());
}

#[test]
fn the_workspace_is_remembered_and_forgotten() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("config/textgate/workspace");
    assert_eq!(stored(&file), None);
    store(&file, Some(dir.path())).unwrap();
    assert_eq!(stored(&file).as_deref(), Some(dir.path()));
    store(&file, None).unwrap();
    store(&file, None).unwrap();
    assert_eq!(stored(&file), None);
    fs::write(&file, "relative/path").unwrap();
    assert_eq!(stored(&file), None, "only absolute paths are trusted");
}

#[test]
fn only_a_folder_chosen_in_the_dialog_becomes_the_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let documents = Documents::default();
    assert!(opened(&documents, dir.path()).is_err());
    documents.granter()(dir.path());
    let root = opened(&documents, dir.path()).unwrap();
    assert_eq!(Workspace::from(&root).path, dir.path().to_str().unwrap());
    let file = dir.path().join("a.md");
    fs::write(&file, "x").unwrap();
    documents.granter()(&file);
    assert!(opened(&documents, &file).is_err(), "a file is not a folder");
    documents.forget_grant(dir.path());
    assert!(opened(&documents, dir.path()).is_err());
}

#[test]
fn reserved_windows_device_names_are_rejected() {
    for name in [
        "CON", "con.md", "PRN", "AUX.txt", "NUL.md", "COM1", "lpt9.md",
    ] {
        assert!(checked_name(name).is_err(), "{name}");
    }
    assert!(checked_name("console.md").is_ok());
    assert!(checked_name("null-notes.md").is_ok());
}

#[cfg(unix)]
#[test]
fn renaming_onto_a_distinct_hard_link_refuses_instead_of_no_oping() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("a.md");
    let b = dir.path().join("b.md");
    fs::write(&a, "shared").unwrap();
    fs::hard_link(&a, &b).unwrap();
    let root = Root::new(dir.path()).unwrap();
    let documents = Documents::default();
    let err = rename(&documents, &root, &a, "b.md").unwrap_err();
    assert!(err.contains("already exists"), "{err}");
    assert!(a.exists() && b.exists());
}

#[test]
fn hidden_entries_inside_workspace_cannot_be_renamed_or_trashed() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    fs::create_dir_all(repo.join(".git")).unwrap();
    let env_file = repo.join(".env");
    fs::write(&env_file, "x").unwrap();
    let root = Root::new(&repo).unwrap();
    let documents = Documents::default();
    assert!(rename(&documents, &root, &env_file, "visible.md").is_err());
    assert!(trash_entry_in(&documents, &root, &env_file).is_err());
    assert!(trash_entry_in(&documents, &root, &repo.join(".git")).is_err());
    assert!(env_file.exists() && repo.join(".git").is_dir());
}
