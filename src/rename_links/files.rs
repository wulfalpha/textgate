//! Filesystem helpers: bounded reads, file identity, hard-link checks and destination paths.
use super::*;

pub(super) fn failure(error: SaveError) -> String {
    match error {
        SaveError::Io { message } | SaveError::AlreadyOpen { message, .. } => message,
        SaveError::Conflict { .. } => {
            "A file changed outside Textgate. No unseen version was overwritten.".into()
        }
    }
}
pub(super) fn io_failure(message: String) -> SaveError {
    SaveError::Io { message }
}
pub(super) fn token() -> String {
    format!(
        "{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}
pub(super) fn projected(path: &Path) -> Result<PathBuf, String> {
    Ok(fs::canonicalize(path.parent().ok_or("No parent folder.")?)
        .map_err(|e| e.to_string())?
        .join(path.file_name().ok_or("No filename.")?))
}
pub(super) fn read(path: &Path) -> Result<String, String> {
    let metadata = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("A source is no longer a regular file.".into());
    }
    let mut bytes = Vec::new();
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    if !file.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("A source is no longer a regular file.".into());
    }
    file.take((FILE_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > FILE_LIMIT {
        return Err("A note exceeds the 4 MiB rename scan limit.".into());
    }
    String::from_utf8(bytes)
        .map_err(|_| "A note is not valid UTF-8. It was not converted or changed.".into())
}
pub(super) fn identity(path: &Path) -> Result<String, String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let m = fs::metadata(path).map_err(|e| e.to_string())?;
        Ok(format!("{}:{}", m.dev(), m.ino()))
    }
    #[cfg(windows)]
    {
        use std::{ffi::c_void, os::windows::io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx,
        };
        let file = fs::File::open(path).map_err(|e| e.to_string())?;
        let mut info: FILE_ID_INFO = unsafe { std::mem::zeroed() };
        // SAFETY: a live handle and correctly sized writable FILE_ID_INFO.
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle() as _,
                FileIdInfo,
                &mut info as *mut _ as *mut c_void,
                std::mem::size_of::<FILE_ID_INFO>() as u32,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(format!(
            "{}:{}",
            info.VolumeSerialNumber,
            info.FileId
                .Identifier
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>()
        ))
    }
}
pub(super) fn hard_linked(path: &Path) -> Result<bool, String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Ok(fs::metadata(path).map_err(|e| e.to_string())?.nlink() > 1)
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_STANDARD_INFO, FileStandardInfo, GetFileInformationByHandleEx,
        };
        let file = fs::File::open(path).map_err(|e| e.to_string())?;
        let mut info: FILE_STANDARD_INFO = unsafe { std::mem::zeroed() };
        // SAFETY: a live handle and a correctly sized FILE_STANDARD_INFO buffer.
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileStandardInfo,
                (&mut info as *mut FILE_STANDARD_INFO).cast(),
                std::mem::size_of::<FILE_STANDARD_INFO>() as u32,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        Ok(info.NumberOfLinks > 1)
    }
}
pub(super) fn label(root: &Root, path: &Path) -> String {
    workspace::relative_label(root, path)
}
pub(super) fn relative(from: &Path, to: &Path) -> Result<String, String> {
    let from: Vec<_> = from.components().collect();
    let to: Vec<_> = to.components().collect();
    let shared = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    if shared == 0 {
        return Err("The renamed note is on a different volume.".into());
    }
    let mut parts = vec!["..".to_owned(); from.len() - shared];
    parts.extend(
        to[shared..]
            .iter()
            .map(|p| p.as_os_str().to_string_lossy().into_owned()),
    );
    Ok(parts.join("/"))
}
pub(super) fn file_id(path: &Path) -> Option<String> {
    let stem = path.file_stem()?.to_str()?;
    let id = stem.split(' ').next()?;
    ((12..=14).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())).then(|| id.into())
}
pub(super) fn destination(path: &Path, name: &str) -> Result<PathBuf, String> {
    let name = workspace::checked_name(name)?;
    let supported = Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| EXTENSIONS.iter().any(|e| s.eq_ignore_ascii_case(e)));
    Ok(path.with_file_name(if supported {
        name.to_owned()
    } else {
        format!(
            "{name}.{}",
            path.extension().and_then(|s| s.to_str()).unwrap_or("md")
        )
    }))
}
