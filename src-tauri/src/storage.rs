use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read},
    path::Path,
    sync::Mutex,
};
use tempfile::NamedTempFile;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as platform;

pub fn stage(path: &Path) -> Result<NamedTempFile, String> {
    platform::stage(path)
}

pub const CONFLICT: &str = "This presentation was changed, moved or deleted outside this window. Your edits are still open. Reopen the latest file or use Save As to keep your edits separately.";
pub type Version = [u8; 32];

pub fn copy_source(path: &Path, destination: &Path) -> Result<(), String> {
    let copy = || {
        fs::copy(path, destination)
            .map(|_| ())
            .map_err(|err| err.to_string())
    };
    #[cfg(target_os = "macos")]
    return macos::coordinate(path, false, copy);
    #[cfg(windows)]
    copy()
}

// Sync clients may update timestamps or replace placeholders without changing
// the actual document. Only a difference in the file bytes is a conflict.
pub fn version(path: &Path) -> Result<Version, String> {
    let mut file = File::open(path).map_err(|err| err.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|err| err.to_string())?;
        if count == 0 {
            return Ok(hash.finalize().into());
        }
        hash.update(&buffer[..count]);
    }
}

fn check_destination(path: &Path, expected: Option<&Version>) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(info) if !info.is_file() => Err("Choose a regular presentation file.".into()),
        Ok(_) => {
            if let Some(previous) = expected {
                if &version(path)? != previous {
                    return Err(CONFLICT.into());
                }
            }
            Ok(true)
        }
        Err(err) if err.kind() == ErrorKind::NotFound => {
            if expected.is_some() {
                Err(CONFLICT.into())
            } else {
                Ok(false)
            }
        }
        Err(err) => Err(err.to_string()),
    }
}

pub fn commit(
    temp: NamedTempFile,
    path: &Path,
    expected: Option<&Version>,
) -> Result<Version, String> {
    let result = version(temp.path())?;
    // Two editor windows may have opened the same revision. Serialize the
    // check and publish step, leaving ZIP creation and hashing concurrent.
    static WRITER: Mutex<()> = Mutex::new(());
    let _writer = WRITER
        .lock()
        .map_err(|_| "Could not acquire the save lock.")?;
    if expected == Some(&result) {
        let check = || check_destination(path, expected).map(|_| ());
        #[cfg(target_os = "macos")]
        macos::coordinate(path, false, check)?;
        #[cfg(windows)]
        check()?;
    } else {
        platform::commit(temp, path, expected)?;
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn staged(path: &Path, data: &[u8]) -> NamedTempFile {
        let mut temp = stage(path).unwrap();
        assert_ne!(temp.path().parent(), path.parent());
        temp.write_all(data).unwrap();
        temp
    }

    #[test]
    fn repeated_saves_keep_one_name_and_skip_identical_bytes() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("CloudStorage/OneDrive-テスト");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join("資料 2.pptx");
        let mut previous = None;
        for data in [b"initial", b"revised", b"updated"] {
            let temp = staged(&path, data);
            assert_eq!(
                fs::read_dir(&folder).unwrap().count(),
                usize::from(previous.is_some())
            );
            previous = Some(commit(temp, &path, previous.as_ref()).unwrap());
            assert_eq!(fs::read(&path).unwrap(), data);
            assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        }
        let file = File::options().write(true).open(&path).unwrap();
        file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000))
            .unwrap();
        drop(file);
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        commit(staged(&path, b"updated"), &path, previous.as_ref()).unwrap();
        assert_eq!(fs::metadata(&path).unwrap().modified().unwrap(), modified);
        fs::remove_file(&path).unwrap();
        assert!(commit(staged(&path, b"restore"), &path, previous.as_ref()).is_err());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    }

    #[test]
    fn concurrent_windows_cannot_silently_overwrite_or_fork_a_document() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("shared.pptx");
        fs::write(&path, b"first").unwrap();
        let original = version(&path).unwrap();
        let updates = [staged(&path, b"edit1"), staged(&path, b"edit2")];
        let results = std::thread::scope(|scope| {
            let submit = |temp| commit(temp, &path, Some(&original));
            updates
                .map(|temp| scope.spawn(move || submit(temp)))
                .map(|thread| thread.join().unwrap())
        });
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert_eq!(
            results
                .iter()
                .find_map(|result| result.as_ref().err())
                .unwrap(),
            CONFLICT
        );
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
        assert_eq!(
            version(&path).unwrap(),
            results.into_iter().find_map(Result::ok).unwrap()
        );
    }
}
