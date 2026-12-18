//! The durable rename journal and its reconciliation with session recovery.
use super::*;

pub(super) fn journal_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(recovery::session_path(app)?.with_file_name("rename.json"))
}
pub(super) fn store(path: &Path, journal: &Journal) -> Result<(), String> {
    let bytes = serde_json::to_vec(journal).map_err(|e| e.to_string())?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err(
            "The rename recovery record exceeds 64 MiB. No further changes were applied.".into(),
        );
    }
    let parent = path.parent().ok_or("No journal directory.")?;
    let mut directory = fs::DirBuilder::new();
    directory.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        directory.mode(0o700);
    }
    directory.create(parent).map_err(|e| e.to_string())?;
    let mut file = tempfile::Builder::new()
        .prefix(".rename-")
        .tempfile_in(parent)
        .map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    if let Ok(directory) = fs::File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}
pub(super) fn load(path: &Path) -> Result<Option<Journal>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.to_string()),
    };
    let mut bytes = Vec::new();
    file.take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err("Rename recovery record exceeds its size limit.".into());
    }
    let mut journal: Journal = serde_json::from_slice(&bytes)
        .map_err(|e| format!("Rename recovery is unreadable: {e}"))?;
    if journal.version != 1
        || !journal.from.is_absolute()
        || !journal.to.is_absolute()
        || journal.from.parent() != journal.to.parent()
    {
        return Err("Rename recovery metadata is unsupported or invalid.".into());
    }
    recovery::validate(&journal.before)?;
    recovery::validate(&journal.after)?;
    if journal.before.tabs.len() != journal.after.tabs.len()
        || journal.before.closed
        || journal.after.closed
    {
        return Err("Rename recovery snapshots do not agree.".into());
    }
    // Receipt identities survive an interruption before the final progress
    // checkpoint. Recognize completion without replaying a source write.
    for item in &mut journal.steps {
        if !item.done
            && item
                .replacement
                .as_ref()
                .is_some_and(|receipt| identity(&item.path).ok().as_ref() == Some(receipt))
        {
            item.done = true;
        }
    }
    Ok(Some(journal))
}
pub(super) fn verified_new(journal: &Journal) -> bool {
    let Ok(current) = identity(&journal.to) else {
        return false;
    };
    current == journal.target_identity
        || journal
            .steps
            .iter()
            .any(|step| step.path == journal.to && step.replacement.as_ref() == Some(&current))
}

// Called before normal session restoration. Never replay filesystem writes.
// A prepared record can cover a crash between the rename and its receipt.
pub(crate) fn reconcile(app: &tauri::AppHandle, session: Session) -> (Session, Vec<String>) {
    reconcile_journal(session, journal_path(app).and_then(|path| load(&path)))
}
pub(crate) fn recovery_seed(app: &tauri::AppHandle) -> Result<Option<Session>, String> {
    Ok(load(&journal_path(app)?)?.map(|journal| journal.before))
}
pub(super) fn reconcile_journal(
    mut session: Session,
    journal: Result<Option<Journal>, String>,
) -> (Session, Vec<String>) {
    match journal {
        Ok(Some(journal)) => {
            let mut warnings = vec!["An unfinished rename has a durable progress record. Review it before retrying; no pending file writes were replayed.".into()];
            if verified_new(&journal) {
                if session == journal.before {
                    session = journal.after.clone();
                } else {
                    for tab in &mut session.tabs {
                        if let Some((path, baseline)) = &mut tab.original {
                            let previous = journal.before.tabs.iter().find(|old| {
                                old.original.as_ref().is_some_and(|(old_path, bytes)| {
                                    old_path == path && bytes == baseline
                                })
                            });
                            if let Some(previous) = previous
                                && let Some(index) = journal
                                    .before
                                    .tabs
                                    .iter()
                                    .position(|old| std::ptr::eq(old, previous))
                                && let Some((mapped, _)) = &journal.after.tabs[index].original
                            {
                                *path = mapped.clone();
                            }
                        }
                    }
                }
            } else if identity(&journal.from).ok().as_ref() != Some(&journal.target_identity) {
                let mut uncertain = BTreeSet::from([journal.from.clone(), journal.to.clone()]);
                for (before, after) in journal.before.tabs.iter().zip(&journal.after.tabs) {
                    if let (Some((old, _)), Some((new, _))) = (&before.original, &after.original)
                        && old != new
                    {
                        uncertain.insert(old.clone());
                        uncertain.insert(new.clone());
                    }
                }
                for tab in &mut session.tabs {
                    if !session.closed
                        && tab
                            .original
                            .as_ref()
                            .is_some_and(|(path, _)| uncertain.contains(path))
                    {
                        tab.original = None;
                        tab.dirty = true;
                    }
                }
                warnings.push("The renamed note's file identity could not be verified. Its recoverable drafts were kept as Untitled; inspect the files before retrying.".into());
            }
            (session, warnings)
        }
        Err(error) => {
            for tab in &mut session.tabs {
                if !session.closed
                    && tab
                        .original
                        .as_ref()
                        .is_some_and(|(path, _)| !path.is_file())
                {
                    tab.original = None;
                    tab.dirty = true;
                }
            }
            (
                session,
                vec![format!(
                    "Rename recovery could not be verified. Missing-path drafts were kept as Untitled. {error}"
                )],
            )
        }
        Ok(None) => (session, vec![]),
    }
}
