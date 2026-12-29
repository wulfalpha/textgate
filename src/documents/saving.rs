//! Atomic, conflict-checked saves and no-replace renames. Symbolic links are followed; the link itself is kept.
use super::*;

// Saves through a symbolic link go to the file it points to, as in most
// editors, so the link itself is kept. Directories and special files are refused.
pub(super) fn resolve(path: &Path) -> io::Result<PathBuf> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => fs::canonicalize(path).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                io::Error::other("This link points to a file that no longer exists.")
            } else {
                error
            }
        }),
        _ => Ok(path.to_path_buf()),
    }
}

pub(super) fn metadata(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() => Ok(Some(meta)),
        Ok(_) => Err(io::Error::other(
            "Choose a regular file; folders and special files are not supported.",
        )),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(super) fn snapshot(path: &Path) -> io::Result<Option<Vec<u8>>> {
    if metadata(path)?.is_none() {
        return Ok(None);
    }
    fs::read(path).map(Some)
}

pub(super) enum WriteError {
    Conflict {
        missing: bool,
        observed: Option<Vec<u8>>,
    },
    Other(SaveError),
}

impl From<io::Error> for WriteError {
    fn from(error: io::Error) -> Self {
        Self::Other(error.into())
    }
}

impl From<SaveError> for WriteError {
    fn from(error: SaveError) -> Self {
        Self::Other(error)
    }
}

impl From<WriteError> for SaveError {
    fn from(error: WriteError) -> Self {
        match error {
            WriteError::Conflict { missing, .. } => SaveError::Conflict { missing },
            WriteError::Other(error) => error,
        }
    }
}

pub(crate) fn save_with_receipt(
    path: &Path,
    bytes: &[u8],
    expected: Option<&[u8]>,
    receipt: impl FnOnce(&Path) -> Result<(), SaveError>,
) -> Result<(), SaveError> {
    save_checked(path, expected, |file| file.write_all(bytes), receipt).map_err(SaveError::from)
}

#[cfg(test)]
pub(super) fn save_with(
    path: &Path,
    expected: Option<&[u8]>,
    write: impl FnOnce(&mut fs::File) -> io::Result<()>,
) -> Result<(), SaveError> {
    save_checked(path, expected, write, |_| Ok(())).map_err(SaveError::from)
}

pub(super) fn save_observed(
    path: &Path,
    bytes: &[u8],
    expected: Option<&[u8]>,
) -> Result<(), WriteError> {
    save_checked(path, expected, |file| file.write_all(bytes), |_| Ok(()))
}

#[cfg(test)]
pub(crate) fn save(path: &Path, bytes: &[u8], expected: Option<&[u8]>) -> Result<(), SaveError> {
    save_with(path, expected, |file| file.write_all(bytes))
}

pub(super) fn save_checked(
    path: &Path,
    expected: Option<&[u8]>,
    write: impl FnOnce(&mut fs::File) -> io::Result<()>,
    receipt: impl FnOnce(&Path) -> Result<(), SaveError>,
) -> Result<(), WriteError> {
    let conflict = |current: Option<Vec<u8>>| WriteError::Conflict {
        missing: current.is_none(),
        observed: current,
    };
    let current = snapshot(path)?;
    if current.as_deref() != expected {
        return Err(conflict(current));
    }
    let original = metadata(path)?;
    if let Some(meta) = &original {
        if meta.permissions().readonly() {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "The document is read-only.",
            )
            .into());
        }
        // Replacing the file would silently separate it from its other links.
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.nlink() > 1 {
                return Err(WriteError::Other(failure(
                    "This file has hard links. Use Save As to avoid breaking them.",
                )));
            }
        }
        // Permission bits alone miss files owned by someone else in a writable folder.
        fs::OpenOptions::new().append(true).open(path)?;
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut builder = tempfile::Builder::new();
    builder.prefix(".textgate-");
    // Temporary files are private; a new document gets the usual umask-based
    // permissions instead, as other editors create it.
    #[cfg(unix)]
    if original.is_none() {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut temporary = builder.tempfile_in(parent)?;
    write(temporary.as_file_mut())?;
    if let Some(meta) = original {
        temporary.as_file().set_permissions(meta.permissions())?;
    }
    temporary.as_file().sync_all()?;
    // Recheck after writing the temporary file. This is conflict detection,
    // not a filesystem-wide lock against other editors racing the final rename.
    let current = snapshot(path)?;
    if current.as_deref() != expected {
        return Err(conflict(current));
    }
    receipt(temporary.path())?;
    persist(temporary, path, expected.is_none())?;
    // Best effort directory durability: some filesystems cannot sync directories.
    // A failure here must not report an unsuccessful save after replacement.
    #[cfg(unix)]
    if let Ok(directory) = fs::File::open(parent) {
        let _ = directory.sync_all();
    }
    Ok(())
}

// Sync clients and virus scanners on Windows briefly hold files open, which
// makes the replacement fail. Retry for a moment before reporting it.
pub(super) fn persist(
    mut temporary: tempfile::NamedTempFile,
    path: &Path,
    create: bool,
) -> Result<(), SaveError> {
    for attempt in 0.. {
        let result = if create {
            temporary.persist_noclobber(path)
        } else {
            temporary.persist(path)
        };
        match result {
            Ok(_) => return Ok(()),
            Err(error)
                if cfg!(windows)
                    && attempt < 5
                    && error.error.kind() == io::ErrorKind::PermissionDenied =>
            {
                temporary = error.file;
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(error)
                if cfg!(windows) && error.error.kind() == io::ErrorKind::PermissionDenied =>
            {
                return Err(failure(
                    "Another program is using the file, so it was not replaced. Try saving again in a moment.",
                ));
            }
            Err(error) => return Err(error.error.into()),
        }
    }
    unreachable!()
}

// `path` moved along with `from`, if it is `from` or inside it.
/// Renames `from` to `to`, failing with `AlreadyExists` instead of replacing an
/// entry at `to`. A check beforehand cannot rule out another program creating
/// `to` just before the rename; these calls make the check and the rename one
/// step. A case-only rename (`a.md` to `A.md`) on a case-insensitive drive names
/// the same entry twice, so Unix callers pass `same` to use an ordinary rename.
/// Windows always uses its non-replacing native operation, including case changes.
pub fn rename_new(from: &Path, to: &Path, same: bool) -> io::Result<()> {
    // Windows can change case with MoveFileExW without enabling replacement.
    // Do not let a stale identity check enable a replacing rename there.
    #[cfg(windows)]
    let _ = same;
    #[cfg(unix)]
    if same {
        return fs::rename(from, to);
    }
    #[cfg(unix)]
    {
        use std::{ffi::CString, os::unix::ffi::OsStrExt};
        let path = |path: &Path| {
            CString::new(path.as_os_str().as_bytes()).map_err(|_| {
                io::Error::new(io::ErrorKind::InvalidInput, "path contains a NUL byte")
            })
        };
        let (from_c, to_c) = (path(from)?, path(to)?);
        // SAFETY: both are valid NUL-terminated paths for the duration of the call.
        #[cfg(target_os = "macos")]
        let result = unsafe { libc::renamex_np(from_c.as_ptr(), to_c.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(target_os = "linux")]
        let result = unsafe {
            libc::renameat2(
                libc::AT_FDCWD,
                from_c.as_ptr(),
                libc::AT_FDCWD,
                to_c.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let result: libc::c_int = {
            let _ = (&from_c, &to_c);
            -2
        };
        if result == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        // Never fall back to a replacing rename on unsupported file systems.
        let unsupported = result == -2
            || matches!(
                error.raw_os_error(),
                Some(libc::EINVAL | libc::ENOSYS | libc::ENOTSUP)
            );
        if unsupported {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "This file system does not support renaming without replacement. Rename the item in your file manager.",
            ));
        }
        Err(error)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
        let wide = |path: &Path| {
            path.as_os_str()
                .encode_wide()
                .chain([0])
                .collect::<Vec<u16>>()
        };
        let (from_w, to_w) = (wide(from), wide(to));
        // Without MOVEFILE_REPLACE_EXISTING, MoveFileExW fails if `to` exists.
        // SAFETY: both are valid NUL-terminated wide strings for the call.
        if unsafe { MoveFileExW(from_w.as_ptr(), to_w.as_ptr(), 0) } != 0 {
            return Ok(());
        }
        Err(io::Error::last_os_error())
    }
}
