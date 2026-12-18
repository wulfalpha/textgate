//! Applying a reviewed plan: rename first, then update each source one step at a time.
use super::*;

pub(super) fn outcome(
    journal: &Journal,
    renamed: Option<workspace::Renamed>,
    patches: Vec<OpenPatch>,
) -> Outcome {
    let label = |path: &Path| {
        path.strip_prefix(&journal.root_given)
            .or_else(|_| path.strip_prefix(&journal.root_real))
            .unwrap_or(path)
            .to_string_lossy()
            .replace('\\', "/")
    };
    Outcome {
        token: journal.token.clone(),
        renamed,
        patches,
        written: journal.steps.iter().filter(|s| s.done).count(),
        pending: journal.steps.iter().filter(|s| !s.done).count(),
        error: journal.error.clone(),
        rename_done: journal.renamed,
        written_files: journal
            .steps
            .iter()
            .filter(|s| s.done)
            .map(|s| label(&s.path))
            .collect(),
        pending_files: journal
            .steps
            .iter()
            .filter(|s| !s.done)
            .map(|s| label(&s.path))
            .collect(),
        editor_files: journal
            .after
            .tabs
            .iter()
            .zip(&journal.before.tabs)
            .filter(|(a, b)| a.contents != b.contents)
            .filter_map(|(a, _)| a.original.as_ref().map(|(path, _)| label(path)))
            .collect(),
    }
}

pub(super) fn after_session(
    plan: &Plan,
    before: &Session,
    checkpoint: &Checkpoint,
    update: bool,
) -> Session {
    let mut after = before.clone();
    let target_real = fs::canonicalize(&plan.target).ok();
    for (tab, editor) in after.tabs.iter_mut().zip(&checkpoint.tabs) {
        if let Some((path, _)) = &mut tab.original
            && fs::canonicalize(&*path).ok() == target_real
        {
            *path = plan.to.clone();
        }
        if update
            && let Some(source) = plan
                .sources
                .iter()
                .find(|source| source.document == Some(editor.document) && !source.edits.is_empty())
        {
            tab.contents = source.after.clone();
            tab.dirty = true;
            let edits = editor_edits(source);
            let map = |position: usize| {
                let mut shift: isize = 0;
                for edit in &edits {
                    if position < edit.from {
                        break;
                    }
                    if position <= edit.to {
                        return (edit.from as isize + shift) as usize
                            + edit.insert.encode_utf16().count();
                    }
                    shift += edit.insert.encode_utf16().count() as isize
                        - (edit.to - edit.from) as isize;
                }
                (position as isize + shift).max(0) as usize
            };
            tab.anchor = map(tab.anchor);
            tab.head = map(tab.head);
            // Selection mapping is performed by CodeMirror during live apply;
            // recovery clamps these prior offsets to the recovered text.
        }
    }
    after
}
pub(super) fn begin(
    plan: &Plan,
    documents: &Documents,
    checkpoint: Checkpoint,
    update: bool,
    path: &Path,
    session_path: &Path,
) -> Result<Outcome, String> {
    preflight(plan, documents, &checkpoint, update)?;
    let before = recovery::capture(documents, checkpoint.clone())?;
    let after = after_session(plan, &before, &checkpoint, update);
    recovery::store(session_path, &before)?;
    let mut journal = Journal {
        version: 1,
        token: plan.token.clone(),
        root_given: plan.root.link_base().into(),
        root_real: plan.root.watch_path().into(),
        from: plan.from.clone(),
        to: plan.to.clone(),
        target_identity: plan.target_identity.clone(),
        before,
        after,
        steps: if update {
            plan.sources
                .iter()
                .filter(|source| source.document.is_none() && !source.edits.is_empty())
                .map(|source| Step {
                    path: if fs::canonicalize(&source.path).ok()
                        == fs::canonicalize(&plan.target).ok()
                    {
                        plan.to.clone()
                    } else {
                        source.path.clone()
                    },
                    before: source.disk.clone().unwrap(),
                    after: source.after.clone(),
                    identity: source.identity.clone().unwrap(),
                    replacement: None,
                    done: false,
                })
                .collect()
        } else {
            vec![]
        },
        renamed: plan.retry,
        error: None,
        named: documents.named_documents(),
    };
    store(path, &journal)?;
    let renamed = if plan.retry {
        workspace::Renamed {
            path: plan.to.to_string_lossy().into_owned(),
            documents: vec![],
        }
    } else {
        match workspace::rename(
            documents,
            &plan.root,
            &plan.target,
            plan.to
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("Invalid destination filename.")?,
        ) {
            Ok(renamed) => renamed,
            Err(error) => {
                journal.error = Some(error.clone());
                let _ = store(path, &journal);
                return Err(format!("Rename failed; no links were changed. {error}"));
            }
        }
    };
    journal.renamed = true;
    journal.named = documents.named_documents();
    // Use the paths actually assigned by native rename, including aliases.
    for (tab, editor) in journal.after.tabs.iter_mut().zip(&checkpoint.tabs) {
        if let Some((_, destination)) = renamed
            .documents
            .iter()
            .find(|(id, _)| *id == editor.document)
            && let Some((path, _)) = &mut tab.original
        {
            *path = destination.into();
        }
    }
    let patches = if update {
        plan.sources
            .iter()
            .filter_map(|source| {
                source
                    .document
                    .filter(|_| !source.edits.is_empty())
                    .map(|document| OpenPatch {
                        document,
                        edits: editor_edits(source),
                    })
            })
            .collect()
    } else {
        vec![]
    };
    if let Err(error) =
        store(path, &journal).and_then(|_| recovery::store(session_path, &journal.after))
    {
        journal.error = Some(format!(
            "The note was renamed, but recovery checkpointing stopped further work: {error}"
        ));
        let _ = store(path, &journal);
    }
    Ok(outcome(&journal, Some(renamed), patches))
}
pub(super) fn step(documents: &Documents, path: &Path, token: &str) -> Result<Outcome, String> {
    let mut journal = load(path)?.ok_or("No rename operation is pending.")?;
    if journal.token != token {
        return Err("The rename operation changed.".into());
    }
    let root = documents
        .root()
        .ok_or("The workspace closed. Review remaining work before continuing.")?;
    if root.link_base() != journal.root_given
        || root.watch_path() != journal.root_real
        || !root.contains(root.link_base())
    {
        return Err("The workspace changed. Remaining files were not changed.".into());
    }
    if journal.error.is_some() {
        return Ok(outcome(&journal, None, vec![]));
    }
    if documents.named_documents() != journal.named {
        journal.error =
            Some("Open tabs changed. Review remaining updates before continuing.".into());
        store(path, &journal)?;
        return Ok(outcome(&journal, None, vec![]));
    }
    if !root.contains(&journal.to) {
        journal.error =
            Some("The renamed note left the workspace. Remaining updates stopped.".into());
        store(path, &journal)?;
        return Ok(outcome(&journal, None, vec![]));
    }
    if !verified_new(&journal) {
        journal.error =
            Some("The renamed note's identity changed. Remaining updates stopped.".into());
        store(path, &journal)?;
        return Ok(outcome(&journal, None, vec![]));
    }
    for item in &journal.steps {
        if !root.contains(&item.path) {
            journal.error =
                Some("A reviewed source left the workspace. Remaining updates stopped.".into());
            store(path, &journal)?;
            return Ok(outcome(&journal, None, vec![]));
        }
        let expected = if item.done { &item.after } else { &item.before };
        let expected_id = if item.done {
            item.replacement.as_ref().unwrap_or(&item.identity)
        } else {
            &item.identity
        };
        let current_id = identity(&item.path).ok();
        let completed_receipt = !item.done
            && item
                .replacement
                .as_ref()
                .is_some_and(|id| current_id.as_ref() == Some(id));
        if !completed_receipt
            && (current_id.as_ref() != Some(expected_id)
                || read(&item.path).ok().as_ref() != Some(expected))
        {
            journal.error = Some(format!(
                "{} changed outside Textgate. Remaining updates stopped.",
                item.path.display()
            ));
            store(path, &journal)?;
            return Ok(outcome(&journal, None, vec![]));
        }
    }
    let Some(index) = journal.steps.iter().position(|step| !step.done) else {
        return Ok(outcome(&journal, None, vec![]));
    };
    let item = journal.steps[index].clone();
    let result = (|| -> Result<(), String> {
        if hard_linked(&item.path)? {
            return Err("A source has hard links. Remaining updates stopped.".into());
        }
        if !root.contains(&item.path) {
            return Err("A remaining source is no longer inside the workspace.".into());
        }
        if documents
            .named_documents()
            .iter()
            .any(|(_, path)| fs::canonicalize(path).ok() == fs::canonicalize(&item.path).ok())
        {
            return Err("A previously closed source is now open. Rebuild its preview instead of writing through the editor.".into());
        }
        let current = read(&item.path)?;
        let stamp = identity(&item.path)?;
        if item.replacement.as_ref() == Some(&stamp) {
            journal.steps[index].done = true;
            store(path, &journal)?;
            return Ok(());
        }
        if current != item.before || stamp != item.identity {
            return Err(format!(
                "{} changed outside Textgate. Remaining updates stopped.",
                item.path.display()
            ));
        }
        documents::save_with_receipt(
            &item.path,
            item.after.as_bytes(),
            Some(item.before.as_bytes()),
            |temporary| {
                if !root.contains(&item.path) {
                    return Err(io_failure(
                        "The source left the workspace before replacement.".into(),
                    ));
                }
                journal.steps[index].replacement = Some(identity(temporary).map_err(io_failure)?);
                store(path, &journal).map_err(io_failure)
            },
        )
        .map_err(failure)?;
        journal.steps[index].done = true;
        store(path, &journal)
    })();
    if let Err(error) = result {
        journal.error = Some(error);
        store(path, &journal)?;
    }
    Ok(outcome(&journal, None, vec![]))
}
