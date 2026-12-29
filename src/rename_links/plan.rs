//! Planning: snapshot sources, classify candidate links, build the preview and preflight it.
use super::*;

pub(super) fn prepare(
    documents: &Documents,
    path: &Path,
    name: &str,
    checkpoint: Checkpoint,
    old: Option<&Journal>,
) -> Result<Plan, String> {
    if checkpoint.closed {
        return Err("A live editor snapshot is required.".into());
    }
    let root = documents
        .root()
        .ok_or("Open a folder before renaming notes.")?;
    if !root.contains(root.link_base()) || !root.contains(path) {
        return Err("The note is no longer inside the chosen workspace.".into());
    }
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("Link updates require a regular note file; linked files can be renamed separately in the file manager.".into());
    }
    if !path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| EXTENSIONS.iter().any(|e| s.eq_ignore_ascii_case(e)))
    {
        return Err("Choose a Markdown or text note for link-aware rename.".into());
    }
    let to = destination(path, name)?;
    if file_id(path).is_some() && file_id(path) != file_id(&to) {
        return Err("Keep the note's ID prefix when changing its title.".into());
    }
    let target_identity = identity(path)?;
    if to != path && fs::symlink_metadata(&to).is_ok() && identity(&to)? != target_identity {
        return Err("The destination already exists.".into());
    }
    let scan = backlinks::inventory(&root, 100_000);
    let paths = scan.paths;
    let mut issues = scan.warnings;
    if !scan.complete {
        issues.push("The workspace inventory is incomplete; link updates are disabled.".into());
    }
    let mut sources = BTreeMap::new();
    let mut used = 0;
    for source in &paths {
        match read(source) {
            Ok(text) => {
                used += text.len();
                if used > TOTAL_LIMIT {
                    issues.push(
                        "The complete rename scan exceeds 16 MiB; link updates are disabled."
                            .into(),
                    );
                    break;
                }
                sources.insert(
                    source.clone(),
                    Source {
                        key: 0,
                        path: source.clone(),
                        identity: Some(identity(source)?),
                        disk: Some(text.clone()),
                        text: text.clone(),
                        after: text,
                        document: None,
                        edits: vec![],
                    },
                );
            }
            Err(error) => issues.push(format!("{}: {error}", label(&root, source))),
        }
    }
    let named = documents.named_documents();
    for tab in &checkpoint.tabs {
        let original = documents.document_path(tab.document).map_err(failure)?;
        let Some(original) = original else { continue };
        if !root.contains(&original) {
            continue;
        }
        let real = fs::canonicalize(&original)
            .or_else(|_| projected(&original).map_err(std::io::Error::other))
            .map_err(|e| e.to_string())?;
        if tab.contents.len() > FILE_LIMIT {
            issues.push(format!(
                "{}: open note exceeds 4 MiB.",
                label(&root, &original)
            ));
            continue;
        }
        if let Some(source) = sources.get_mut(&real) {
            source.path = original;
            source.text = tab.contents.clone();
            source.after = tab.contents.clone();
            source.document = Some(tab.document);
        } else if !real.exists() {
            sources.insert(
                real,
                Source {
                    key: 0,
                    path: original,
                    identity: None,
                    disk: None,
                    text: tab.contents.clone(),
                    after: tab.contents.clone(),
                    document: Some(tab.document),
                    edits: vec![],
                },
            );
        } else {
            match read(&real) {
                Ok(disk) => {
                    used += disk.len();
                    sources.insert(
                        real.clone(),
                        Source {
                            key: 0,
                            path: original,
                            identity: Some(identity(&real)?),
                            disk: Some(disk),
                            text: tab.contents.clone(),
                            after: tab.contents.clone(),
                            document: Some(tab.document),
                            edits: vec![],
                        },
                    );
                }
                Err(error) => issues.push(format!("{}: {error}", original.display())),
            }
        }
    }
    let target_real = fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !sources.contains_key(&target_real) {
        match read(&target_real) {
            Ok(text) => {
                used += text.len();
                sources.insert(
                    target_real.clone(),
                    Source {
                        key: 0,
                        path: path.into(),
                        identity: Some(target_identity.clone()),
                        disk: Some(text.clone()),
                        text: text.clone(),
                        after: text,
                        document: None,
                        edits: vec![],
                    },
                );
            }
            Err(error) => issues.push(format!("{}: {error}", path.display())),
        }
    }
    if used > TOTAL_LIMIT {
        issues.push("The rename snapshot exceeds 16 MiB; link updates are disabled.".into());
    }
    for (key, source) in sources.values_mut().enumerate() {
        source.key = key;
    }
    let old_real = if let Some(old) = old {
        projected(&old.from)?
    } else {
        fs::canonicalize(path).map_err(|e| e.to_string())?
    };
    let mut prior_links = BTreeMap::new();
    if let Some(old) = old {
        for step in &old.steps {
            if !step.done {
                prior_links.insert(
                    fs::canonicalize(&step.path)
                        .or_else(|_| projected(&step.path).map_err(std::io::Error::other))
                        .unwrap_or(step.path.clone()),
                    removed_links(&step.before, &step.after),
                );
            }
        }
        for (before, after) in old.before.tabs.iter().zip(&old.after.tabs) {
            if before.contents != after.contents
                && let Some((path, _)) = &after.original
            {
                prior_links.insert(
                    fs::canonicalize(path)
                        .or_else(|_| projected(path).map_err(std::io::Error::other))
                        .unwrap_or(path.clone()),
                    removed_links(&before.contents, &after.contents),
                );
            }
        }
    }
    Ok(Plan {
        token: token(),
        root,
        from: old.map_or_else(|| path.to_path_buf(), |old| old.from.clone()),
        target: path.to_path_buf(),
        to,
        old_real,
        target_identity,
        sources: sources.into_values().collect(),
        paths,
        named,
        checkpoint,
        issues,
        finalized: false,
        retry: old.is_some(),
        prior_links,
    })
}

// Classify against the pre-rename target and its proposed spelling. Comparing
// projected paths first also handles case-only renames before the disk mutation.
#[derive(PartialEq)]
pub(super) enum Target {
    Old,
    New,
    Other,
}
pub(super) fn target(
    plan: &Plan,
    documents: &Documents,
    source: &Path,
    path: &str,
    wiki: bool,
) -> Target {
    let Ok(paths) =
        crate::note_links::candidates(Some(&plan.root), Some(source), path, wiki, &EXTENSIONS)
    else {
        return Target::Other;
    };
    let Ok(new_real) = projected(&plan.to) else {
        return Target::Other;
    };
    for path in paths {
        let normalized = projected(&path).ok();
        if normalized.as_ref() == Some(&new_real) {
            return Target::New;
        }
        if plan.retry
            && normalized.as_ref() == Some(&plan.old_real)
            && fs::symlink_metadata(&path).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
        {
            return Target::Old;
        }
        if let Ok(real) = fs::canonicalize(&path)
            && real.is_file()
            && (plan.root.contains(&real)
                || documents.chosen(&real)
                || documents.granted_path_for(&real).is_some())
        {
            return if identity(&real).ok().as_ref() == Some(&plan.target_identity) {
                Target::Old
            } else {
                Target::Other
            };
        }
    }
    Target::Other
}
pub(super) fn classify(
    plan: &Plan,
    documents: &Documents,
    source: &Path,
    text: &str,
) -> Result<(usize, usize), String> {
    let mut old = 0;
    let mut new = 0;
    for (path, wiki) in backlinks::outgoing(text)? {
        if wiki && notes::link_id(&path).is_some() {
            continue;
        }
        match target(plan, documents, source, &path, wiki) {
            Target::Old => old += 1,
            Target::New => new += 1,
            _ => {}
        }
    }
    Ok((old, new))
}
pub(super) fn finalize(
    plan: &mut Plan,
    documents: &Documents,
    candidates: Vec<Candidates>,
) -> Result<Preview, String> {
    let mut all: BTreeMap<_, _> = candidates
        .into_iter()
        .map(|file| (file.key, file.spans))
        .collect();
    let scan = backlinks::inventory(&plan.root, 100_000);
    let mut sources = std::mem::take(&mut plan.sources);
    for source in &mut sources {
        let spans = all
            .remove(&source.key)
            .ok_or("The parser did not return every source. Rebuild the preview.")?;
        let before = match classify(plan, documents, &source.path, &source.text) {
            Ok(value) => value,
            Err(error) => {
                plan.issues
                    .push(format!("{}: {error}", source.path.display()));
                continue;
            }
        };
        let real = fs::canonicalize(&source.path)
            .or_else(|_| projected(&source.path).map_err(std::io::Error::other))
            .unwrap_or(source.path.clone());
        if let Some(prior) = plan.prior_links.get(&real) {
            for link in backlinks::outgoing(&source.text)? {
                if prior.contains(&link)
                    && target(plan, documents, &source.path, &link.0, link.1) == Target::Other
                {
                    plan.issues.push(format!("{}: a pending destination changed or cannot be resolved safely; review it manually before bulk retry.", source.path.display()));
                }
            }
        }
        let (allowed, excluded) = guards(&source.text);
        for span in spans {
            let from = byte_at(&source.text, span.from)?;
            let to = byte_at(&source.text, span.to)?;
            let raw = source
                .text
                .get(from..to)
                .ok_or("An invalid destination span was returned.")?;
            let url = if span.wiki {
                raw.to_owned()
            } else {
                unescape(raw)
            };
            let Some(path) = backlinks::link_path(&url) else {
                continue;
            };
            let Some(in_table) =
                allowed_span(&source.text, &span, from, to, &path, &allowed, &excluded)
            else {
                continue;
            };
            if span.wiki
                && let Some(id) = notes::link_id(&path)
            {
                if scan.ids.get(id).is_some_and(|paths| paths.len() > 1) {
                    plan.issues.push(format!(
                        "Ambiguous ID {id}; resolve duplicates before bulk updates."
                    ));
                }
                continue;
            }
            if target(plan, documents, &source.path, &path, span.wiki) != Target::Old {
                continue;
            }
            if span.reference
                && !backlinks::outgoing(&source.text)?
                    .iter()
                    .any(|(p, w)| !w && p == &path)
            {
                continue;
            }
            let parent = fs::canonicalize(source.path.parent().ok_or("No source folder.")?)
                .map_err(|e| e.to_string())?;
            let mut replacement = relative(&parent, &projected(&plan.to)?)?;
            let had_extension = Path::new(&path)
                .extension()
                .and_then(|s| s.to_str())
                .is_some_and(|s| EXTENSIONS.iter().any(|e| s.eq_ignore_ascii_case(e)));
            if span.wiki && !had_extension && replacement.to_ascii_lowercase().ends_with(".md") {
                replacement.truncate(replacement.len() - 3);
            }
            let hash = raw.find('#').unwrap_or(raw.len());
            let mut insert = encode(&replacement) + &raw[hash..];
            let after = source.text[to..].trim_start();
            let has_alias = after.starts_with('|') || (in_table && after.starts_with(r"\|"));
            if span.wiki && !has_alias {
                insert.push_str(if in_table { r"\|" } else { "|" });
                insert.push_str(raw);
            }
            if insert != raw {
                source.edits.push(RawEdit {
                    from,
                    to,
                    before: raw.into(),
                    insert,
                });
            }
        }
        source.edits.sort_by_key(|edit| edit.from);
        if source
            .edits
            .windows(2)
            .any(|pair| pair[0].to > pair[1].from)
        {
            return Err("Overlapping link edits were refused.".into());
        }
        source.after = source.text.clone();
        for edit in source.edits.iter().rev() {
            source.after.replace_range(edit.from..edit.to, &edit.insert);
        }
        let after = classify(plan, documents, &source.path, &source.after)?;
        if after.0 != 0 || after.1 < before.0 + before.1 {
            plan.issues.push(format!(
                "{}: not every parsed link could be safely rewritten.",
                label(&plan.root, &source.path)
            ));
        }
        if !source.edits.is_empty() && source.document.is_none() {
            let meta = fs::metadata(&source.path).map_err(|e| e.to_string())?;
            if meta.permissions().readonly() {
                plan.issues
                    .push(format!("{} is read-only.", source.path.display()));
            }
            if hard_linked(&source.path)? {
                plan.issues.push(format!(
                    "{} has hard links; it cannot be atomically rewritten safely.",
                    source.path.display()
                ));
            }
        }
    }
    plan.sources = sources;
    plan.finalized = true;
    Ok(Preview {
        token: plan.token.clone(),
        from: plan.from.to_string_lossy().into_owned(),
        to: plan.to.to_string_lossy().into_owned(),
        files: plan
            .sources
            .iter()
            .filter(|source| !source.edits.is_empty())
            .map(|source| PreviewFile {
                path: source.path.to_string_lossy().into_owned(),
                label: label(&plan.root, &source.path),
                editor: source.document.is_some(),
                edits: editor_edits(source),
            })
            .collect(),
        issues: plan.issues.clone(),
        retry: plan.retry,
    })
}

pub(super) fn preflight(
    plan: &Plan,
    documents: &Documents,
    checkpoint: &Checkpoint,
    update: bool,
) -> Result<(), String> {
    let root = documents
        .root()
        .ok_or("The workspace closed. Rebuild the preview.")?;
    if root.link_base() != plan.root.link_base()
        || root.watch_path() != plan.root.watch_path()
        || !root.contains(root.link_base())
    {
        return Err("The workspace changed. Rebuild the preview.".into());
    }
    if !root.contains(&plan.target)
        || !root.contains(&plan.to)
        || !fs::symlink_metadata(&plan.target)
            .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
    {
        return Err("The target's location or file type changed. Rebuild the preview.".into());
    }
    if !same_checkpoint(&plan.checkpoint, checkpoint) || documents.named_documents() != plan.named {
        return Err("Editor contents or open tabs changed. Rebuild the preview.".into());
    }
    if identity(&plan.target)? != plan.target_identity {
        return Err("The target note changed identity. Rebuild the preview.".into());
    }
    if fs::symlink_metadata(&plan.to).is_ok() && identity(&plan.to)? != plan.target_identity {
        return Err("The destination now exists. No files were changed.".into());
    }
    if update {
        if !plan.finalized || !plan.issues.is_empty() {
            return Err(
                "The preview is incomplete or blocked. Use Rename Only or fix the reported issues."
                    .into(),
            );
        }
        let scan = backlinks::inventory(&root, 100_000);
        if !scan.complete || !scan.warnings.is_empty() || scan.paths != plan.paths {
            return Err("Workspace files changed. Rebuild the preview.".into());
        }
        for source in &plan.sources {
            if !root.contains(&source.path) {
                return Err("A source left the workspace.".into());
            }
            match (&source.disk, &source.identity) {
                (Some(bytes), Some(stamp))
                    if identity(&source.path)? == *stamp && read(&source.path)? == *bytes => {}
                (None, None) if fs::symlink_metadata(&source.path).is_err() => {}
                _ => {
                    return Err(format!(
                        "{} changed. Rebuild the preview.",
                        label(&root, &source.path)
                    ));
                }
            }
            if source.document.is_none() && !source.edits.is_empty() {
                if hard_linked(&source.path)? {
                    return Err("A source acquired hard links. Rebuild the preview.".into());
                }
                fs::OpenOptions::new()
                    .append(true)
                    .open(&source.path)
                    .map_err(|e| format!("{}: {e}", source.path.display()))?;
            }
        }
    }
    Ok(())
}
