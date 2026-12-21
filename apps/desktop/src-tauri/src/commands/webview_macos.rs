//! Report WKWebView navigation failures that wry 0.55.1 does not forward.
//! Only observe failures. Certificate validation belongs to WebKit and macOS.

use std::collections::HashMap;
use std::ffi::{c_char, CStr};
use std::sync::{Mutex, OnceLock};

use objc::runtime::{class_addMethod, class_getInstanceMethod, Class, Imp, Object, Sel, NO};
use objc::{msg_send, sel, sel_impl};
use tauri::{AppHandle, Emitter};

struct HookEntry {
    app: AppHandle,
    label: String,
}

static HOOKS: OnceLock<Mutex<HashMap<usize, HookEntry>>> = OnceLock::new();

fn hooks() -> &'static Mutex<HashMap<usize, HookEntry>> {
    HOOKS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Register a child webview and install the delegate methods on the main
/// thread via `with_webview`. The registry is keyed by the WKWebView pointer
/// because the delegate callbacks only receive the WKWebView.
pub async fn install_hooks(
    app: &AppHandle,
    webview: &tauri::Webview,
    label: &str,
) -> Result<(), String> {
    let entry = HookEntry {
        app: app.clone(),
        label: label.to_string(),
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    webview
        .with_webview(move |platform| {
            let wk = platform.inner() as *mut Object;
            let installed = unsafe { install_delegate_methods(wk) };
            let registered = installed
                && hooks().lock().is_ok_and(|mut map| {
                    map.insert(wk as usize, entry);
                    true
                });
            let _ = tx.send(registered);
        })
        .map_err(|err| err.to_string())?;
    if rx.await.unwrap_or(false) {
        Ok(())
    } else {
        Err("Could not register WebKit navigation callbacks".to_string())
    }
}

/// Forget a closed webview's hook entry.
pub fn remove_hooks(label: &str) {
    if let Ok(mut map) = hooks().lock() {
        map.retain(|_, entry| entry.label != label);
    }
}

unsafe fn install_delegate_methods(wk: *mut Object) -> bool {
    if wk.is_null() {
        return false;
    }
    let delegate: *mut Object = msg_send![wk, navigationDelegate];
    if delegate.is_null() {
        return false;
    }
    let cls: *mut Class = msg_send![delegate, class];
    if cls.is_null() {
        return false;
    }

    let failed = std::mem::transmute::<
        unsafe extern "C" fn(*mut Object, Sel, *mut Object, *mut Object, *mut Object),
        Imp,
    >(did_fail_navigation);

    for name in [
        "webView:didFailProvisionalNavigation:withError:",
        "webView:didFailNavigation:withError:",
    ] {
        if !add_method(cls, name, failed, c"v@:@@@") {
            return false;
        }
    }
    // WebKit caches optional selectors when the delegate is assigned. Wry
    // already assigned this delegate before we could add the two methods.
    let _: () = msg_send![wk, setNavigationDelegate: delegate];
    true
}

unsafe fn add_method(cls: *mut Class, name: &str, imp: Imp, types: &CStr) -> bool {
    let sel = Sel::register(name);
    if !class_getInstanceMethod(cls, sel).is_null() {
        return true;
    }
    class_addMethod(cls, sel, imp, types.as_ptr()) != NO
}

unsafe fn ns_string(obj: *mut Object) -> String {
    if obj.is_null() {
        return String::new();
    }
    let utf8: *const c_char = msg_send![obj, UTF8String];
    if utf8.is_null() {
        return String::new();
    }
    CStr::from_ptr(utf8).to_string_lossy().into_owned()
}

unsafe extern "C" fn did_fail_navigation(
    _this: *mut Object,
    _cmd: Sel,
    webview: *mut Object,
    _navigation: *mut Object,
    error: *mut Object,
) {
    if webview.is_null() || error.is_null() {
        return;
    }
    let entry = hooks().lock().ok().and_then(|map| {
        map.get(&(webview as usize))
            .map(|e| (e.app.clone(), e.label.clone()))
    });
    let Some((app, label)) = entry else {
        return;
    };

    let domain_obj: *mut Object = msg_send![error, domain];
    let domain = ns_string(domain_obj);
    let code: isize = msg_send![error, code];
    let message_obj: *mut Object = msg_send![error, localizedDescription];
    let message = ns_string(message_obj);

    // Cancelled navigations (link-away, reload, close) and WebKit's
    // "interrupted by policy change" (downloads / target=_blank) are not
    // failures the user should see.
    if domain.contains("NSURLErrorDomain") && code == -999 {
        return;
    }
    if domain.contains("WebKitErrorDomain") && code == 102 {
        return;
    }

    let kind = if domain.contains("NSURLErrorDomain") && (-1206..=-1200).contains(&code) {
        "tls"
    } else if domain.contains("NSURLErrorDomain") {
        "network"
    } else {
        "unknown"
    };

    let _ = app.emit(
        "webview://load-failed",
        serde_json::json!({
            "label": label,
            "code": kind,
            "message": message,
        }),
    );
}
