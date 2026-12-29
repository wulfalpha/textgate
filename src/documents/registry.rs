//! The open-document registry: native slots, path identities, grants and disk baselines.
use super::*;

pub(super) fn normalize(path: &Path) -> PathBuf {
    path.components().collect()
}

// Two paths name the same file when they resolve to the same place, including
// through linked folders. A file that does not exist yet is placed by its folder.
pub(super) fn identity(target: &Path) -> PathBuf {
    fs::canonicalize(target).unwrap_or_else(|_| {
        target
            .parent()
            .zip(target.file_name())
            .and_then(|(parent, name)| fs::canonicalize(parent).ok().map(|dir| dir.join(name)))
            .unwrap_or_else(|| normalize(target))
    })
}

pub(super) fn moved(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    let rest = path.strip_prefix(from).ok()?;
    Some(if rest.as_os_str().is_empty() {
        to.to_path_buf()
    } else {
        to.join(rest)
    })
}

// The file or folder itself, plus where it really is unless it is a link
// (moving or trashing a link leaves the file it points to in place).
pub(super) fn places(path: &Path) -> io::Result<(PathBuf, Option<PathBuf>)> {
    let link = fs::symlink_metadata(path)?.file_type().is_symlink();
    Ok((
        normalize(path),
        (!link).then(|| fs::canonicalize(path)).transpose()?,
    ))
}

// Where a path that does not exist yet will really be, by its folder.
pub(super) fn identity_in_folder(path: &Path) -> Option<PathBuf> {
    let (parent, name) = path.parent().zip(path.file_name())?;
    fs::canonicalize(parent).ok().map(|dir| dir.join(name))
}

pub(super) fn gone() -> SaveError {
    failure("This document is no longer open.")
}

impl Documents {
    // Keep the original spelling of a native grant when a link reaches the
    // same file through another folder alias (or a normalized ../ path).
    pub(crate) fn granted_path_for(&self, real: &Path) -> Option<PathBuf> {
        let granted = self.granted.lock().unwrap().clone();
        granted
            .into_iter()
            .find(|path| fs::canonicalize(path).is_ok_and(|path| path == real))
    }

    pub(crate) fn document_path(&self, document: DocumentId) -> Result<Option<PathBuf>, SaveError> {
        self.open
            .lock()
            .unwrap()
            .get(&document)
            .map(|slots| slots.baseline.as_ref().map(|(path, _)| path.clone()))
            .ok_or_else(gone)
    }

    pub(crate) fn named_documents(&self) -> Vec<(DocumentId, PathBuf)> {
        let mut paths: Vec<_> = self
            .open
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(&id, slots)| slots.baseline.as_ref().map(|(path, _)| (id, path.clone())))
            .collect();
        paths.sort_by_key(|(id, _)| *id);
        paths
    }

    // Derived exclusively from native document baselines, never arbitrary paths
    // supplied by JavaScript. Parent watches survive atomic file replacement.
    pub(crate) fn watch_parents(&self) -> HashSet<PathBuf> {
        self.open
            .lock()
            .unwrap()
            .values()
            .filter_map(|slots| slots.baseline.as_ref()?.0.parent().map(Path::to_path_buf))
            .collect()
    }

    pub(crate) fn disk_changes(&self) -> Vec<DiskChange> {
        let originals: Vec<_> = self
            .open
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(&document, slots)| {
                slots.baseline.clone().map(|version| (document, version))
            })
            .collect();
        originals
            .into_iter()
            .map(|(document, (path, baseline))| match snapshot(&path) {
                Ok(current) => DiskChange {
                    document,
                    changed: current != baseline,
                    missing: current.is_none(),
                    error: None,
                },
                Err(error) => DiskChange {
                    document,
                    changed: false,
                    missing: false,
                    error: Some(error.to_string()),
                },
            })
            .collect()
    }

    /// Only document handles already owned by this process may be checkpointed.
    /// Paths and original bytes never come from the webview's checkpoint data.
    pub(crate) fn recovery_baselines(
        &self,
        ids: &[DocumentId],
    ) -> Result<Vec<Option<Version>>, SaveError> {
        let open = self.open.lock().unwrap();
        ids.iter()
            .map(|id| {
                open.get(id)
                    .map(|slots| slots.baseline.clone())
                    .ok_or_else(gone)
            })
            .collect()
    }

    /// Called only with records read by the native recovery store. Dirty
    /// buffers retain their old baseline; clean tabs read today's disk bytes.
    pub(crate) fn restore_recovery(
        &self,
        original: Option<Version>,
        contents: &str,
        dirty: bool,
    ) -> Result<(DocumentId, Option<PathBuf>, Vec<u8>), SaveError> {
        if original
            .as_ref()
            .is_some_and(|(path, _)| !path.is_absolute())
        {
            return Err(failure("The recovery file contains a relative path."));
        }
        let id = self.create();
        let result = (|| {
            let path = original.as_ref().map(|(path, _)| path.clone());
            if let Some(path) = &path {
                self.remember(path);
            }
            if !dirty && let Some((path, baseline)) = &original {
                let bytes = self.open_with(id, path, baseline.is_none())?;
                self.keep(id, path)?;
                return Ok((id, Some(path.clone()), bytes));
            }
            let mut open = self.open.lock().unwrap();
            if let Some(path) = &path {
                let file = identity(path);
                Self::check_free(&open, id, &file)?;
                open.get_mut(&id).ok_or_else(gone)?.file = Some(file);
            }
            open.get_mut(&id).ok_or_else(gone)?.baseline = original;
            Ok((id, path, contents.as_bytes().to_vec()))
        })();
        if result.is_err() {
            self.close(id);
        }
        result
    }

    // Files chosen in the native Open and Save dialogs. These are the exact
    // paths the user picked, unlike the fs scope, which resolves symlinks and
    // so refuses files reached through linked folders.
    #[cfg(test)]
    pub(super) fn grant(&self, path: &Path) {
        self.granted.lock().unwrap().insert(normalize(path));
    }
    pub fn granter(&self) -> impl Fn(&Path) + Send + 'static {
        let granted = self.granted.clone();
        move |path| {
            granted.lock().unwrap().insert(normalize(path));
        }
    }

    /// Chosen in a native dialog or passed by the OS, exactly as given.
    pub fn chosen(&self, path: &Path) -> bool {
        self.granted.lock().unwrap().contains(&normalize(path))
    }

    pub fn forget_grant(&self, path: &Path) {
        self.granted.lock().unwrap().remove(&normalize(path));
    }

    pub fn remember_grant(&self, path: &Path) {
        self.remember(path);
    }

    // A file a tab has opened or saved stays allowed, so closing the folder it
    // came from does not stop that tab from saving.
    pub(super) fn remember(&self, path: &Path) {
        self.granted.lock().unwrap().insert(normalize(path));
    }

    pub fn root(&self) -> Option<Root> {
        self.root.lock().unwrap().clone()
    }

    pub fn set_root(&self, root: Option<Root>) {
        *self.root.lock().unwrap() = root;
    }

    /// Renames a file or folder, moving the documents inside it along so they
    /// keep saving to the same file. Returns each moved document's new path.
    /// Never replaces an entry at `to`, except the same entry under another
    /// case (`same`).
    pub fn rename(
        &self,
        from: &Path,
        to: &Path,
        same: bool,
    ) -> io::Result<Vec<(DocumentId, PathBuf)>> {
        let (given, real) = places(from)?;
        let real_to = real.as_ref().and_then(|_| identity_in_folder(to));
        // Held across the rename (one quick call) so no save sees a half-moved state.
        let mut open = self.open.lock().unwrap();
        rename_new(from, to, same)?;
        let follow = |path: &Path| {
            moved(path, &given, to).or_else(|| {
                real.as_deref()
                    .zip(real_to.as_deref())
                    .and_then(|(real, real_to)| moved(path, real, real_to))
            })
        };
        let mut changed = Vec::new();
        for (&id, slots) in open.iter_mut() {
            for version in [&mut slots.opening, &mut slots.approved] {
                if let Some(path) = version.as_ref().and_then(|(path, _)| follow(path)) {
                    version.as_mut().unwrap().0 = path;
                }
            }
            let file = slots.file.as_deref().and_then(follow);
            let target = slots.baseline.as_ref().and_then(|(path, _)| follow(path));
            if let Some(file) = &file {
                slots.file = Some(file.clone());
            }
            // A tab that reached the file another way (a linked folder) follows
            // the file itself.
            if let (Some(path), Some(baseline)) = (target.or(file), slots.baseline.as_mut()) {
                baseline.0 = path.clone();
                changed.push((id, path));
            }
        }
        drop(open);
        for (_, path) in &changed {
            self.remember(path);
        }
        Ok(changed)
    }

    /// The documents holding `path` or a file inside it, before it is removed.
    pub fn holding(&self, path: &Path) -> io::Result<Vec<DocumentId>> {
        let (given, real) = places(path)?;
        let inside = |file: &Path| {
            file.starts_with(&given) || real.as_deref().is_some_and(|real| file.starts_with(real))
        };
        Ok(self
            .open
            .lock()
            .unwrap()
            .iter()
            .filter(|(_, slots)| {
                slots.file.as_deref().is_some_and(inside)
                    || slots
                        .baseline
                        .as_ref()
                        .is_some_and(|(path, _)| inside(path))
            })
            .map(|(&id, _)| id)
            .collect())
    }

    pub(super) fn create(&self) -> DocumentId {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.open.lock().unwrap().insert(id, Slots::default());
        id
    }

    pub(crate) fn close(&self, document: DocumentId) {
        self.open.lock().unwrap().remove(&document);
    }

    pub(super) fn target(&self, path: &Path) -> Result<PathBuf, SaveError> {
        let inside = || self.root().is_some_and(|root| root.contains_visible(path));
        if !path.is_absolute() || !(self.chosen(path) || inside()) {
            return Err(failure(
                "Choose the file through Open, Save As, or a native file-open request first.",
            ));
        }
        Ok(resolve(path)?)
    }

    // A file belongs to at most one document: two tabs editing one file would
    // each see the other's saves as outside edits.
    pub(super) fn check_free(
        open: &HashMap<DocumentId, Slots>,
        document: DocumentId,
        file: &Path,
    ) -> Result<(), SaveError> {
        match open
            .iter()
            .find(|(id, slots)| **id != document && slots.file.as_deref() == Some(file))
        {
            Some((&holder, _)) => Err(SaveError::AlreadyOpen {
                document: holder,
                message: "That file is open in another tab. Close it there first.".into(),
            }),
            None if open.contains_key(&document) => Ok(()),
            None => Err(gone()),
        }
    }

    #[cfg(test)]
    pub(super) fn open(&self, document: DocumentId, path: &Path) -> Result<Vec<u8>, SaveError> {
        self.open_with(document, path, false)
    }

    pub(super) fn open_with(
        &self,
        document: DocumentId,
        path: &Path,
        allow_missing: bool,
    ) -> Result<Vec<u8>, SaveError> {
        let target = self.target(path)?;
        let file = identity(&target);
        Self::check_free(&self.open.lock().unwrap(), document, &file)?;
        let bytes = snapshot(&target)?;
        if bytes.is_none() {
            if !allow_missing {
                return Err(failure("The file no longer exists."));
            }
            if !target.parent().is_some_and(Path::is_dir) {
                return Err(failure(
                    "The parent folder does not exist. Create it before opening a new file.",
                ));
            }
        }
        let mut open = self.open.lock().unwrap();
        open.get_mut(&document).ok_or_else(gone)?.opening = Some((target, bytes.clone()));
        Ok(bytes.unwrap_or_default())
    }

    // Opening can still be cancelled after reading (unsaved-changes prompt), so
    // the baseline changes only once the editor shows the new document.
    pub(super) fn keep(&self, document: DocumentId, path: &Path) -> Result<(), SaveError> {
        let target = self.target(path)?;
        let file = identity(&target);
        let mut open = self.open.lock().unwrap();
        // Checked again: another document may have opened the file meanwhile.
        Self::check_free(&open, document, &file)?;
        let slots = open.get_mut(&document).ok_or_else(gone)?;
        if slots
            .opening
            .as_ref()
            .is_some_and(|(opened, _)| *opened == target)
        {
            slots.baseline = slots.opening.take();
            slots.file = Some(file);
            slots.approved = None;
            drop(open);
            self.remember(path);
            Ok(())
        } else {
            Err(failure("The file changed while opening. Open it again."))
        }
    }

    pub(super) fn save(
        &self,
        document: DocumentId,
        path: &Path,
        contents: &[u8],
        mode: SaveMode,
    ) -> Result<(), SaveError> {
        let target = self.target(path)?;
        let file = identity(&target);
        // The lock is held only to read and update the slots, never for disk
        // access, so a slow save in one tab does not block the others.
        let stored = {
            let open = self.open.lock().unwrap();
            Self::check_free(&open, document, &file)?;
            let slots = &open[&document];
            let stored = |slot: &Option<Version>| {
                slot.as_ref()
                    .filter(|(stored, _)| *stored == target)
                    .map(|(_, bytes)| bytes.clone())
            };
            match mode {
                SaveMode::Overwrite => stored(&slots.approved),
                SaveMode::Save | SaveMode::Replace => stored(&slots.baseline),
            }
        };
        let expected = match (stored, mode) {
            (Some(bytes), _) => bytes,
            // Save As onto an unopened destination must come from an explicit
            // native dialog grant, never solely from workspace membership.
            (None, SaveMode::Replace) if self.chosen(path) => snapshot(&target)?,
            (None, SaveMode::Replace) => {
                return Err(failure(
                    "Choose the destination through Save As before replacing it.",
                ));
            }
            (None, _) => return Err(failure("Open the document again before saving.")),
        };
        match save_observed(&target, contents, expected.as_deref()) {
            Ok(()) => {
                // A newly created file now resolves fully.
                let file = identity(&target);
                if let Some(slots) = self.open.lock().unwrap().get_mut(&document) {
                    slots.file = Some(file);
                    slots.baseline = Some((target, Some(contents.to_vec())));
                    slots.approved = None;
                }
                self.remember(path);
                Ok(())
            }
            Err(WriteError::Conflict { missing, observed }) => {
                // Approval covers only the exact version observed during this
                // conflict check; a later outside edit produces another conflict.
                if let Some(slots) = self.open.lock().unwrap().get_mut(&document) {
                    slots.approved = Some((target, observed));
                }
                Err(SaveError::Conflict { missing })
            }
            Err(WriteError::Other(error)) => Err(error),
        }
    }
}
