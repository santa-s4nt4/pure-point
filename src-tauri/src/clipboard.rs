#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CStr, CString};
#[cfg(target_os = "macos")]
use tauri::ipc::{Channel, Response};

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn pp_read_canvas_clipboard(stored: *const c_char) -> *mut c_char;
    fn pp_promise_canvas_image(
        token: *const c_char,
        callback: extern "C" fn(*const c_char, bool),
    ) -> bool;
    fn pp_canvas_image_pending(token: *const c_char) -> bool;
    fn pp_cancel_canvas_image(token: *const c_char);
    fn pp_copy_rendered_pdf(
        token: *const c_char,
        path: *const c_char,
        width: usize,
        height: usize,
    ) -> bool;
    fn free(ptr: *mut c_void);
}

#[cfg(target_os = "macos")]
struct ImageProvider {
    token: CString,
    owner: String,
    request: Channel<()>,
}

#[cfg(target_os = "macos")]
static IMAGE_PROVIDER: std::sync::Mutex<Option<ImageProvider>> = std::sync::Mutex::new(None);

#[cfg(target_os = "macos")]
extern "C" fn image_requested(token: *const c_char, requested: bool) {
    // AppKit passes a borrowed UTF-8 token valid for this call only. Never
    // let a late callback for a replaced selection start a newer render.
    let key = unsafe { CStr::from_ptr(token) };
    let mut provider = IMAGE_PROVIDER.lock().unwrap();
    let Some(image) = provider
        .as_ref()
        .filter(|image| image.token.as_c_str() == key)
    else {
        return;
    };
    if requested {
        let channel = image.request.clone();
        drop(provider);
        if channel.send(()).is_err() {
            unsafe { pp_cancel_canvas_image(token) };
        }
    } else {
        provider.take();
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn promise_canvas_image(
    window: tauri::WebviewWindow,
    token: String,
    request: Channel<()>,
) -> Result<bool, String> {
    let token = CString::new(token).map_err(|_| "Invalid clipboard token.")?;
    IMAGE_PROVIDER.lock().unwrap().replace(ImageProvider {
        token: token.clone(),
        owner: window.label().to_owned(),
        request,
    });
    let owned = unsafe { pp_promise_canvas_image(token.as_ptr(), image_requested) };
    if !owned {
        image_requested(token.as_ptr(), false);
    }
    Ok(owned)
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn canvas_image_pending(token: String) -> Result<bool, String> {
    let token = CString::new(token).map_err(|_| "Invalid clipboard token.")?;
    Ok(unsafe { pp_canvas_image_pending(token.as_ptr()) })
}

#[cfg(target_os = "macos")]
pub fn pending_image_owner() -> Option<String> {
    let (token, owner) = IMAGE_PROVIDER
        .lock()
        .unwrap()
        .as_ref()
        .map(|image| (image.token.clone(), image.owner.clone()))?;
    unsafe { pp_canvas_image_pending(token.as_ptr()) }.then_some(owner)
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn cancel_canvas_image(token: String) -> Result<(), String> {
    let token = CString::new(token).map_err(|_| "Invalid clipboard token.")?;
    unsafe { pp_cancel_canvas_image(token.as_ptr()) };
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn write_canvas_image(
    token: String,
    html: String,
    width: f64,
    height: f64,
    count: usize,
    pixel_width: usize,
    pixel_height: usize,
) -> Result<(), String> {
    use std::os::unix::ffi::OsStrExt;
    if !width.is_finite()
        || !height.is_finite()
        || width <= 0.
        || height <= 0.
        || count == 0
        || pixel_width == 0
        || pixel_height == 0
        || pixel_width.max(pixel_height) > 16384
        || pixel_width.saturating_mul(pixel_height) > 16_777_216
    {
        return Err("Invalid clipboard image dimensions.".into());
    }
    let token = CString::new(token).map_err(|_| "Invalid clipboard token.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let pdf = tempfile::NamedTempFile::new().map_err(|e| e.to_string())?;
        crate::pdf::render(pdf.path(), html, width, height, count, true)?;
        let path = CString::new(pdf.path().as_os_str().as_bytes()).map_err(|e| e.to_string())?;
        if !unsafe {
            pp_copy_rendered_pdf(token.as_ptr(), path.as_ptr(), pixel_width, pixel_height)
        } {
            return Err("Could not turn the rendered selection into a PNG.".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn read_canvas_clipboard() -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(|| {
        // The native reader returns UTF-8 JSON allocated with strndup.
        let stored = SELECTION
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|copy| CString::new(copy.token.as_str()).ok());
        let ptr = unsafe {
            pp_read_canvas_clipboard(stored.as_ref().map_or(std::ptr::null(), |s| s.as_ptr()))
        };
        if ptr.is_null() {
            return Err("Could not read the Mac clipboard.".to_owned());
        }
        let json = unsafe { CStr::from_ptr(ptr) }
            .to_string_lossy()
            .into_owned();
        unsafe { free(ptr.cast()) };
        Ok(Response::new(json))
    })
    .await
    .map_err(|error| error.to_string())?
}

// The pasteboard carries a token. Keep its slide data in this process and
// retain the original disk-backed media while another window may paste it.
struct Selection {
    token: String,
    json: String,
    media: Vec<String>,
}
static SELECTION: std::sync::Mutex<Option<Selection>> = std::sync::Mutex::new(None);

#[tauri::command]
pub fn store_selection(token: String, json: String, media: Vec<String>) -> Result<(), String> {
    crate::movies::retain_movies(&media)?;
    let previous = SELECTION
        .lock()
        .unwrap()
        .replace(Selection { token, json, media });
    if let Some(old) = previous {
        crate::movies::release_movies(old.media);
    }
    Ok(())
}

#[tauri::command]
pub fn read_selection(token: String) -> Result<Option<String>, String> {
    let selection = SELECTION.lock().unwrap();
    let Some(copy) = selection.as_ref().filter(|c| c.token == token) else {
        return Ok(None);
    };
    crate::movies::retain_movies(&copy.media)?;
    Ok(Some(copy.json.clone()))
}
