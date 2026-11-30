#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void, CStr, CString};
#[cfg(target_os = "macos")]
use tauri::ipc::Response;

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn pp_read_canvas_clipboard(stored: *const c_char) -> *mut c_char;
    fn pp_write_canvas_image(token: *const c_char, png: *const u8, length: usize) -> bool;
    fn free(ptr: *mut c_void);
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn write_canvas_image(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let token = request
        .headers()
        .get("x-selection-token")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| uuid::Uuid::parse_str(v).ok())
        .ok_or("Missing clipboard selection.")?;
    let tauri::ipc::InvokeBody::Raw(png) = request.body() else {
        return Err("Missing clipboard image.".into());
    };
    let token = CString::new(token.to_string()).unwrap();
    if !unsafe { pp_write_canvas_image(token.as_ptr(), png.as_ptr(), png.len()) } {
        return Err("Could not write the clipboard image.".into());
    }
    Ok(())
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
