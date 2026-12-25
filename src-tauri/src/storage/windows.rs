use std::{
    env, io,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
    ptr,
};
use tempfile::{Builder, NamedTempFile};
use windows_sys::Win32::Storage::FileSystem::{
    GetVolumePathNameW, MoveFileExW, ReplaceFileW, SetFileAttributesW, FILE_ATTRIBUTE_NORMAL,
};

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

fn volume(directory: &Path) -> Option<Vec<u16>> {
    let name = wide(directory);
    let mut root = vec![0; 32768];
    if unsafe { GetVolumePathNameW(name.as_ptr(), root.as_mut_ptr(), root.len() as u32) } == 0 {
        return None;
    }
    root.truncate(root.iter().position(|value| *value == 0)?);
    Some(root)
}

fn parent(path: &Path) -> Result<PathBuf, String> {
    path.parent()
        .ok_or("Choose a destination for the presentation.")?
        .canonicalize()
        .map_err(|error| error.to_string())
}

pub(super) fn stage(path: &Path) -> Result<NamedTempFile, String> {
    let directory = parent(path)?;
    let mut builder = Builder::new();
    builder.prefix(".pure-point-").suffix(".tmp");
    if let Some(destination) = volume(&directory) {
        let roots: Vec<_> = ["OneDrive", "OneDriveCommercial", "OneDriveConsumer"]
            .into_iter()
            .filter_map(env::var_os)
            .filter_map(|value| PathBuf::from(value).canonicalize().ok())
            .collect();
        let temp = env::temp_dir().canonicalize().ok();
        let outside = roots
            .iter()
            .filter(|root| directory.starts_with(root))
            .filter_map(|root| root.parent());
        for candidate in temp.as_deref().into_iter().chain(outside) {
            if !roots.iter().any(|root| candidate.starts_with(root))
                && volume(candidate).as_ref() == Some(&destination)
            {
                if let Ok(file) = builder.tempfile_in(candidate) {
                    return Ok(file);
                }
            }
        }
    }
    builder
        .tempfile_in(directory)
        .map_err(|error| error.to_string())
}

pub(super) fn commit(
    temp: NamedTempFile,
    path: &Path,
    expected: Option<&super::Version>,
) -> Result<(), String> {
    let target = parent(path)?.join(path.file_name().ok_or("Invalid presentation name.")?);
    let mut staged = temp.into_temp_path();
    let source = wide(&staged);
    let destination = wide(&target);
    // ReplaceFileW opens the replacement exclusively. Clear tempfile's
    // temporary attribute after closing the writer, before publishing it.
    if unsafe { SetFileAttributesW(source.as_ptr(), FILE_ATTRIBUTE_NORMAL) } == 0 {
        return Err(io::Error::last_os_error().to_string());
    }
    let backup_dir = Builder::new()
        .prefix(".pure-point-")
        .suffix(".tmp")
        .tempdir_in(parent(&staged)?)
        .map_err(|error| error.to_string())?;
    let backup = backup_dir.path().join("original.tmp");
    let original = wide(&backup);
    if !super::check_destination(path, expected)? {
        return staged
            .persist_noclobber(target)
            .map_err(|error| error.to_string());
    }
    let replaced = unsafe {
        ReplaceFileW(
            destination.as_ptr(),
            source.as_ptr(),
            original.as_ptr(),
            0,
            ptr::null(),
            ptr::null(),
        )
    };
    if replaced != 0 {
        staged.disable_cleanup(true);
        return Ok(());
    }
    let error = io::Error::last_os_error();
    // Windows can fail after moving the original aside. Restore only if the
    // name is still free, otherwise retain the original for manual recovery.
    if backup.try_exists().unwrap_or(true)
        && unsafe { MoveFileExW(original.as_ptr(), destination.as_ptr(), 0) } == 0
    {
        let _ = backup_dir.keep();
        return Err(format!(
            "Save failed ({error}). Recover the original from {}.",
            backup.display()
        ));
    }
    Err(error.to_string())
}
