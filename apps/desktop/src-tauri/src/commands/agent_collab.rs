//! Ephemeral MCP endpoint for agent-to-agent dispatch in one conversation.
//! Each participant process gets its own bearer-token bridge. Tool calls are
//! forwarded to the webview that owns the conversation, which runs a visible
//! turn for the target agent and replies with the final text.
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::sync::{mpsc, Arc, LazyLock, Mutex};
use std::time::Duration;
use tauri::ipc::Channel;
use tiny_http::{Header, Method, Request, Response, Server};

const MAX_BODY: u64 = 32 * 1024;
const STOPPED: &str = "Agent collaboration ended. Do not retry.";
const MAX_WAIT: Duration = Duration::from_secs(900);

type Owner = (String, String); // workspace webview, participant id

struct Bridge {
    stopped: bool,
    pending: HashMap<String, mpsc::Sender<Result<String, String>>>,
}
type Shared = Arc<Mutex<Bridge>>;

static BRIDGES: LazyLock<Mutex<HashMap<Owner, Shared>>> = LazyLock::new(Default::default);
static REQUEST_IDS: LazyLock<Mutex<u64>> = LazyLock::new(Default::default);

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 96
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

fn next_request_id() -> String {
    let mut counter = REQUEST_IDS.lock().unwrap_or_else(|e| e.into_inner());
    *counter += 1;
    format!("collab-{}", *counter)
}

#[tauri::command]
pub async fn start_collab_bridge(
    webview: tauri::Webview,
    id: String,
    token: String,
    on_request: Channel<String>,
) -> Result<String, String> {
    super::chrome_bookmarks::require_app_view(&webview)?;
    if !valid_id(&id) || token.len() != 36 {
        return Err("Invalid collaboration bridge".into());
    }
    let owner = (webview.label().to_owned(), id.clone());
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let host = server.server_addr().to_string();
    let endpoint = format!("http://{host}/mcp");
    let bridge: Shared = Arc::new(Mutex::new(Bridge {
        stopped: false,
        pending: HashMap::new(),
    }));
    {
        let mut bridges = BRIDGES.lock().map_err(|_| STOPPED)?;
        if bridges.contains_key(&owner) {
            return Err("Duplicate collaboration bridge".into());
        }
        bridges.insert(owner.clone(), bridge.clone());
    }
    let thread_owner = owner.clone();
    let result = std::thread::Builder::new()
        .name("collab-mcp".into())
        .spawn(move || {
            let auth = format!("Bearer {token}");
            while live(&bridge) {
                let mut req = match server.recv_timeout(Duration::from_millis(200)) {
                    Ok(Some(req)) => req,
                    Ok(None) => continue,
                    Err(_) => break,
                };
                if !authorized(&req, &host, &auth) {
                    let _ = req.respond(Response::empty(403));
                    continue;
                }
                if req.method() != &Method::Post {
                    let _ = req.respond(Response::empty(405));
                    continue;
                }
                let mut body = Vec::new();
                if req
                    .as_reader()
                    .take(MAX_BODY + 1)
                    .read_to_end(&mut body)
                    .is_err()
                    || body.len() as u64 > MAX_BODY
                {
                    let _ = req.respond(Response::empty(413));
                    continue;
                }
                let Ok(message) = serde_json::from_slice::<Value>(&body) else {
                    let _ = req.respond(Response::empty(400));
                    continue;
                };
                let reply = rpc(&message, |tool, args| {
                    if !live(&bridge) {
                        return Err(STOPPED.into());
                    }
                    let request_id = next_request_id();
                    let (tx, rx) = mpsc::channel();
                    {
                        let mut state = bridge.lock().map_err(|_| STOPPED)?;
                        if state.stopped {
                            return Err(STOPPED.into());
                        }
                        state.pending.insert(request_id.clone(), tx);
                    }
                    let payload = json!({
                        "requestId": request_id,
                        "tool": tool,
                        "arguments": args,
                    });
                    if on_request.send(payload.to_string()).is_err() {
                        if let Ok(mut state) = bridge.lock() {
                            state.pending.remove(&request_id);
                        }
                        return Err(STOPPED.into());
                    }
                    match rx.recv_timeout(MAX_WAIT) {
                        Ok(outcome) => outcome,
                        Err(_) => {
                            if let Ok(mut state) = bridge.lock() {
                                state.pending.remove(&request_id);
                            }
                            Err("Agent dispatch timed out".into())
                        }
                    }
                });
                if let Some(value) = reply {
                    let mut response = Response::from_string(value.to_string());
                    if let Ok(header) = Header::from_bytes("Content-Type", "application/json") {
                        response.add_header(header);
                    }
                    let _ = req.respond(response);
                } else {
                    let _ = req.respond(Response::empty(202));
                }
            }
            revoke(&thread_owner);
            // Dropping the bridge releases any waiting callers.
            if let Ok(mut state) = bridge.lock() {
                state.stopped = true;
                state.pending.clear();
            }
        });
    if let Err(e) = result {
        revoke(&owner);
        return Err(e.to_string());
    }
    Ok(endpoint)
}

fn authorized(req: &Request, host: &str, auth: &str) -> bool {
    let header = |name: &'static str| {
        req.headers()
            .iter()
            .find(|h| h.field.equiv(name))
            .map(|h| h.value.as_str())
    };
    req.url() == "/mcp"
        && header("Origin").is_none()
        && header("Host") == Some(host)
        && header("Authorization") == Some(auth)
}

fn live(bridge: &Shared) -> bool {
    bridge.lock().is_ok_and(|state| !state.stopped)
}

fn revoke(owner: &Owner) {
    if let Ok(mut bridges) = BRIDGES.lock() {
        if let Some(bridge) = bridges.remove(owner) {
            if let Ok(mut state) = bridge.lock() {
                state.stopped = true;
                state.pending.clear();
            }
        }
    }
}

fn respond(owner: &Owner, request_id: &str, outcome: Result<String, String>) {
    if let Ok(bridges) = BRIDGES.lock() {
        if let Some(bridge) = bridges.get(owner) {
            if let Ok(mut state) = bridge.lock() {
                if let Some(tx) = state.pending.remove(request_id) {
                    let _ = tx.send(outcome);
                }
            }
        }
    }
}

#[tauri::command]
pub async fn stop_collab_bridge(webview: tauri::Webview, id: String) -> Result<(), String> {
    super::chrome_bookmarks::require_app_view(&webview)?;
    revoke(&(webview.label().to_owned(), id));
    Ok(())
}

#[tauri::command]
pub async fn collab_respond(
    webview: tauri::Webview,
    id: String,
    request_id: String,
    result: Option<String>,
    error: Option<String>,
) -> Result<(), String> {
    super::chrome_bookmarks::require_app_view(&webview)?;
    let outcome = match error {
        Some(error) => Err(error),
        None => Ok(result.unwrap_or_default()),
    };
    respond(&(webview.label().to_owned(), id), &request_id, outcome);
    Ok(())
}

pub fn close_collab_bridges(owner: Option<&str>) {
    let mut bridges = BRIDGES.lock().unwrap_or_else(|e| e.into_inner());
    bridges.retain(|(label, _), bridge| {
        if owner.is_some_and(|owner| owner != label) {
            return true;
        }
        if let Ok(mut state) = bridge.lock() {
            state.stopped = true;
            state.pending.clear();
        }
        false
    });
}

fn rpc(message: &Value, call: impl FnOnce(&str, &Value) -> Result<String, String>) -> Option<Value> {
    let id = message.get("id")?;
    let params = &message["params"];
    let result = match message["method"].as_str()? {
        "initialize" => json!({
            "protocolVersion": match params["protocolVersion"].as_str() {
                Some("2025-11-25") => "2025-11-25",
                Some("2025-03-26") => "2025-03-26",
                _ => "2025-06-18",
            },
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "folyn-collab", "version": "1.0.0"}
        }),
        "ping" => json!({}),
        "tools/list" => json!({"tools": [
            {
                "name": "list_agents",
                "description": "List the agent CLIs available in this Folyn workspace for collaboration.",
                "inputSchema": {"type": "object", "properties": {}, "additionalProperties": false}
            },
            {
                "name": "dispatch_agent",
                "description": "Send a task to another agent CLI in the same Folyn conversation and wait for its final reply. Use it to delegate, review, or get a second opinion. The conversation shows the dispatched task and reply.",
                "inputSchema": {"type": "object", "required": ["agent", "prompt"], "additionalProperties": false, "properties": {
                    "agent": {"type": "string", "description": "Agent id or display name from list_agents"},
                    "prompt": {"type": "string", "maxLength": 8000}
                }}
            }
        ]}),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or_default();
            if !matches!(name, "list_agents" | "dispatch_agent") {
                return Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Unknown method or tool"}}));
            }
            let args = &params["arguments"];
            if name == "dispatch_agent"
                && (args["agent"].as_str().is_none_or(str::is_empty)
                    || args["prompt"].as_str().is_none_or(str::is_empty))
            {
                return Some(json!({"jsonrpc": "2.0", "id": id, "result": {
                    "content": [{"type": "text", "text": "agent and prompt are required"}],
                    "isError": true
                }}));
            }
            let (text, error) = match call(name, args) {
                Ok(text) => (text, false),
                Err(error) => (error, true),
            };
            json!({"content": [{"type": "text", "text": text}], "isError": error})
        }
        _ => {
            return Some(json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Unknown method or tool"}}))
        }
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tiny_http::TestRequest;

    #[test]
    fn authenticates_cli_and_rejects_browser_requests() {
        let host = "127.0.0.1:4321";
        let auth = "Bearer test-token";
        let request = || {
            TestRequest::new()
                .with_path("/mcp")
                .with_method(Method::Post)
                .with_header(Header::from_bytes("Host", host).unwrap())
                .with_header(Header::from_bytes("Authorization", auth).unwrap())
        };
        assert!(authorized(&request().into(), host, auth));
        assert!(!authorized(&request().into(), host, "Bearer other"));
        assert!(!authorized(&request().into(), "foreign.example", auth));
        let web = request().with_header(Header::from_bytes("Origin", "https://example.org").unwrap());
        assert!(!authorized(&web.into(), host, auth));
    }

    #[test]
    fn lists_collaboration_tools_and_routes_calls() {
        let list = rpc(&json!({"id": 1, "method": "tools/list"}), |_, _| panic!()).unwrap();
        let tools = list["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 2);
        assert_eq!(tools[0]["name"], "list_agents");
        assert_eq!(tools[1]["name"], "dispatch_agent");

        let call = json!({"id": 2, "method": "tools/call", "params": {
            "name": "dispatch_agent", "arguments": {"agent": "codex", "prompt": "review"}
        }});
        let result = rpc(&call, |tool, args| {
            assert_eq!(tool, "dispatch_agent");
            assert_eq!(args["agent"], "codex");
            Ok("done".into())
        })
        .unwrap();
        assert_eq!(result["result"]["content"][0]["text"], "done");
        assert_eq!(result["result"]["isError"], false);

        let invalid = rpc(
            &json!({"id": 3, "method": "tools/call", "params": {"name": "dispatch_agent", "arguments": {}}}),
            |_, _| panic!(),
        )
        .unwrap();
        assert_eq!(invalid["result"]["isError"], true);

        let unknown = rpc(&json!({"id": 4, "method": "tools/call", "params": {"name": "eval"}}), |_, _| panic!()).unwrap();
        assert!(unknown.get("error").is_some());
        assert!(rpc(&json!({"method": "notifications/initialized"}), |_, _| panic!()).is_none());
    }

    #[test]
    fn revocation_and_responses_release_waiters() {
        let owner = ("main".to_string(), "participant-1".to_string());
        let bridge: Shared = Arc::new(Mutex::new(Bridge { stopped: false, pending: HashMap::new() }));
        BRIDGES.lock().unwrap().insert(owner.clone(), bridge.clone());
        let (tx, rx) = mpsc::channel();
        bridge.lock().unwrap().pending.insert("req-1".into(), tx);
        respond(&owner, "req-1", Ok("review done".into()));
        assert_eq!(rx.recv().unwrap(), Ok("review done".into()));

        revoke(&owner);
        assert!(!live(&bridge));
        assert!(BRIDGES.lock().unwrap().get(&owner).is_none());
    }
}
