use super::{check_destination, Version};
use std::ffi::{c_char, c_void, CStr, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use tempfile::NamedTempFile;

unsafe extern "C" {
    fn pp_coordinate_document(
        path: *const c_char,
        writing: bool,
        context: *mut c_void,
        access: extern "C" fn(*mut c_void),
        error: *mut c_char,
        capacity: usize,
    ) -> bool;
    fn pp_publish_document(
        staged: *const c_char,
        destination: *const c_char,
        exists: bool,
        error: *mut c_char,
        capacity: usize,
    ) -> bool;
}

fn filename(path: &Path) -> Result<CString, String> {
    CString::new(path.as_os_str().as_bytes()).map_err(|err| err.to_string())
}

pub(super) fn coordinate(
    path: &Path,
    writing: bool,
    action: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    extern "C" fn access(context: *mut c_void) {
        // NSFileCoordinator calls its accessor synchronously, within the
        // lifetime of the borrowed closure. No Rust unwinding across ObjC.
        let callback = unsafe { &mut *context.cast::<&mut dyn FnMut()>() };
        callback();
    }
    let path = filename(path)?;
    let mut error = [0i8; 1024];
    let mut result = Err("Could not coordinate access to the presentation.".to_owned());
    let mut action = Some(action);
    let mut run = || {
        if let Some(action) = action.take() {
            result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(action))
                .unwrap_or_else(|_| Err("Could not access the presentation.".into()));
        }
    };
    let mut callback: &mut dyn FnMut() = &mut run;
    let ok = unsafe {
        pp_coordinate_document(
            path.as_ptr(),
            writing,
            (&mut callback as *mut &mut dyn FnMut()).cast(),
            access,
            error.as_mut_ptr(),
            error.len(),
        )
    };
    if !ok {
        return Err(unsafe { CStr::from_ptr(error.as_ptr()) }
            .to_string_lossy()
            .into_owned());
    }
    result
}

pub(super) fn stage(_path: &Path) -> Result<NamedTempFile, String> {
    NamedTempFile::new().map_err(|err| err.to_string())
}

pub(super) fn commit(
    temp: NamedTempFile,
    path: &Path,
    expected: Option<&Version>,
) -> Result<(), String> {
    let staged = filename(temp.path())?;
    let destination = filename(path)?;
    coordinate(path, true, || {
        let exists = check_destination(path, expected)?;
        let mut error = [0i8; 1024];
        let ok = unsafe {
            pp_publish_document(
                staged.as_ptr(),
                destination.as_ptr(),
                exists,
                error.as_mut_ptr(),
                error.len(),
            )
        };
        if !ok {
            return Err(unsafe { CStr::from_ptr(error.as_ptr()) }
                .to_string_lossy()
                .into_owned());
        }
        Ok(())
    })
}
