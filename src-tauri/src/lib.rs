use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};

struct AppState {
    server_child: Mutex<Option<Child>>,
}

#[tauri::command]
fn open_devtools(window: WebviewWindow) {
    #[cfg(any(debug_assertions, feature = "devtools"))]
    {
        if window.is_devtools_open() {
            window.close_devtools();
        } else {
            window.open_devtools();
        }
    }
    #[cfg(not(any(debug_assertions, feature = "devtools")))]
    {
        let _ = window;
    }
}

const MAX_LOG_FILE_SIZE_BYTES: u64 = 2 * 1024 * 1024; // 2 MB

fn enforce_log_file_size_limit(log_file_path: &Path) {
    if let Ok(meta) = fs::metadata(log_file_path) {
        if meta.len() >= MAX_LOG_FILE_SIZE_BYTES {
            if fs::remove_file(log_file_path).is_err() {
                let _ = OpenOptions::new().write(true).truncate(true).open(log_file_path);
            }
        }
    }
}

#[tauri::command]
fn open_logs_folder(app: AppHandle) -> Result<String, String> {
    let data_dir = app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("./drivegram-data"));
    let _ = fs::create_dir_all(&data_dir);
    enforce_log_file_size_limit(&data_dir.join("drivegram.log"));

    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("explorer").arg(&data_dir).spawn();
    }

    Ok(data_dir.to_string_lossy().to_string())
}

fn is_allowed_http_url(url: &str) -> bool {
    let trimmed = url.trim().to_ascii_lowercase();
    trimmed.starts_with("https://") || trimmed.starts_with("http://")
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !is_allowed_http_url(&url) {
        return Err("Apenas URLs HTTP/HTTPS são permitidas".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let _ = Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", url.trim()])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("open")
            .arg(url.trim())
            .spawn()
            .or_else(|_| Command::new("xdg-open").arg(url.trim()).spawn())
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_in_external_player(url: String, title: String) -> Result<bool, String> {
    if !is_allowed_http_url(&url) {
        return Err("Apenas URLs HTTP/HTTPS são permitidas".to_string());
    }
    let clean_url = url.trim();
    let safe_title: String = title
        .chars()
        .filter(|c| *c != '\r' && *c != '\n')
        .take(180)
        .collect();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let vlc_candidates = [
            PathBuf::from(r"C:\Program Files\VideoLAN\VLC\vlc.exe"),
            PathBuf::from(r"C:\Program Files (x86)\VideoLAN\VLC\vlc.exe"),
        ];

        for vlc in vlc_candidates {
            if vlc.exists() {
                let res = Command::new(&vlc)
                    .arg(clean_url)
                    .arg(format!("--meta-title={}", &safe_title))
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn();
                if res.is_ok() {
                    return Ok(true);
                }
            }
        }

        // Fallback: create temporary .m3u playlist and launch with default system player
        let temp_dir = std::env::temp_dir();
        let m3u_path = temp_dir.join("drivegram_stream.m3u");
        let m3u_content = format!("#EXTM3U\n#EXTINF:-1,{}\n{}\n", safe_title, clean_url);
        if fs::write(&m3u_path, m3u_content).is_ok() {
            let res = Command::new("explorer.exe")
                .arg(&m3u_path)
                .creation_flags(CREATE_NO_WINDOW)
                .spawn();
            if res.is_ok() {
                return Ok(true);
            }
        }

        // Last fallback: open URL directly via protocol handler (no cmd.exe shell)
        let _ = Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", clean_url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("open")
            .arg(clean_url)
            .spawn()
            .or_else(|_| Command::new("xdg-open").arg(clean_url).spawn())
            .map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn stop_backend_server(app: AppHandle) -> Result<bool, String> {
    if let Some(state) = app.try_state::<AppState>() {
        if let Ok(mut lock) = state.server_child.lock() {
            if let Some(mut child) = lock.take() {
                log::info!("DriveGram: stop_backend_server command invoked. Killing child PID {}", child.id());
                let _ = child.kill();
                let _ = child.wait();
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn find_server_bundle(app: &AppHandle) -> Option<PathBuf> {
    // 1. Check relative to resources directory
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidates = [
            res_dir.join("www").join("nodejs-project").join("server.bundle.js"),
            res_dir.join("_up_").join("www").join("nodejs-project").join("server.bundle.js"),
            res_dir.join("server.bundle.js"),
        ];
        for candidate in candidates {
            if candidate.exists() {
                return Some(candidate);
            }
        }
    }

    // 2. Check relative to current executable dir
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidates = [
                exe_dir.join("www").join("nodejs-project").join("server.bundle.js"),
                exe_dir.join("resources").join("www").join("nodejs-project").join("server.bundle.js"),
                exe_dir.join("resources").join("_up_").join("www").join("nodejs-project").join("server.bundle.js"),
            ];
            for candidate in candidates {
                if candidate.exists() {
                    return Some(candidate);
                }
            }
        }
    }

    // 3. Fallback to current working directory
    let dev_path = Path::new("www").join("nodejs-project").join("server.bundle.js");
    if dev_path.exists() {
        return Some(dev_path);
    }

    None
}

fn find_node_executable(app: &AppHandle) -> PathBuf {
    // 1. Verificar na pasta de recursos (instalador Tauri/NSIS empacotado)
    if let Ok(res_dir) = app.path().resource_dir() {
        let candidates = [
            res_dir.join("bin").join("node.exe"),
            res_dir.join("bin").join("node"),
            res_dir.join("node.exe"),
            res_dir.join("node"),
            res_dir.join("_up_").join("bin").join("node.exe"),
            res_dir.join("resources").join("bin").join("node.exe"),
        ];
        for candidate in candidates {
            if candidate.exists() {
                log::info!("DriveGram: runtime Node.js embutido localizado em: {:?}", candidate);
                return candidate;
            }
        }
    }

    // 2. Verificar relativo ao executavel principal (DriveGram.exe)
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidates = [
                exe_dir.join("bin").join("node.exe"),
                exe_dir.join("node.exe"),
                exe_dir.join("resources").join("bin").join("node.exe"),
                exe_dir.join("resources").join("node.exe"),
            ];
            for candidate in candidates {
                if candidate.exists() {
                    log::info!("DriveGram: runtime Node.js embutido localizado na pasta do app: {:?}", candidate);
                    return candidate;
                }
            }
        }
    }

    // 3. Verificar pasta local de desenvolvimento (src-tauri/bin/node.exe ou bin/node.exe)
    let dev_candidates = [
        PathBuf::from("src-tauri").join("bin").join("node.exe"),
        PathBuf::from("bin").join("node.exe"),
    ];
    for candidate in dev_candidates {
        if candidate.exists() {
            log::info!("DriveGram: runtime Node.js local de desenvolvimento localizado em: {:?}", candidate);
            return candidate;
        }
    }

    // 4. Fallback para o comando global do sistema caso não haja runtime embutido
    log::info!("DriveGram: runtime embutido não localizado, usando 'node' do sistema (PATH)");
    PathBuf::from("node")
}

fn start_backend_server(app: &AppHandle) -> Option<Child> {
    let data_dir = app.path().app_data_dir().unwrap_or_else(|_| PathBuf::from("./drivegram-data"));
    let _ = fs::create_dir_all(&data_dir);

    let uploads_dir = data_dir.join("uploads");
    let _ = fs::create_dir_all(&uploads_dir);

    let log_file_path = data_dir.join("drivegram.log");
    enforce_log_file_size_limit(&log_file_path);

    let mut log_opts = OpenOptions::new();
    log_opts.create(true).append(true);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_SHARE_READ (1) | FILE_SHARE_WRITE (2) | FILE_SHARE_DELETE (4)
        log_opts.share_mode(0x00000007);
    }
    let log_file = log_opts.open(&log_file_path).ok();

    if let Some(bundle_path) = find_server_bundle(app) {
        let node_bin = find_node_executable(app);
        let mut cmd = Command::new(&node_bin);
        cmd.arg("--max-old-space-size=4096");
        cmd.arg(&bundle_path);
        cmd.env("PORT", "5000");
        cmd.env("NODE_ENV", "production");
        cmd.env("DRIVEGRAM_EMBEDDED", "1");
        cmd.env("DRIVEGRAM_DATA_DIR", &data_dir);
        cmd.env("DRIVEGRAM_UPLOADS_DIR", &uploads_dir);

        if let Some(parent) = bundle_path.parent() {
            let public_dir = parent.join("public");
            if public_dir.join("index.html").exists() {
                cmd.env("DRIVEGRAM_STATIC_DIR", &public_dir);
            }
        }
        if let Ok(res_dir) = app.path().resource_dir() {
            let candidates = [
                res_dir.join("www").join("nodejs-project").join("public"),
                res_dir.join("_up_").join("www").join("nodejs-project").join("public"),
                res_dir.join("public"),
                res_dir.join("dist"),
            ];
            for cand in candidates {
                if cand.join("index.html").exists() {
                    cmd.env("DRIVEGRAM_STATIC_DIR", &cand);
                    break;
                }
            }
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        if let Some(file) = log_file {
            if let Ok(err_file) = file.try_clone() {
                cmd.stdout(Stdio::from(file));
                cmd.stderr(Stdio::from(err_file));
            }
        }

        match cmd.spawn() {
            Ok(child) => {
                log::info!("DriveGram Node.js backend server started with {:?} (PID: {})", node_bin, child.id());
                return Some(child);
            }
            Err(e) => {
                log::error!("Could not start internal Node server with {:?}: {}", node_bin, e);
            }
        }
    } else {
        log::info!("Server bundle not found locally; assuming external server or dev mode.");
    }

    None
}

#[cfg(target_os = "windows")]
fn purge_stale_webview_cache() {
    if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
        let eb_default = Path::new(&local_app_data)
            .join("com.drivegram.desktop")
            .join("EBWebView")
            .join("Default");
        let targets = [
            eb_default.join("Service Worker"),
            eb_default.join("CacheStorage"),
            eb_default.join("ScriptCache"),
            eb_default.join("Cache"),
        ];
        for target in targets {
            if target.exists() {
                let _ = fs::remove_dir_all(&target);
            }
        }
    }
}

fn is_drivegram_backend_healthy() -> bool {
    use std::io::{Read, Write};
    let addr = match "127.0.0.1:5000".parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut stream = match std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_millis(250)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_millis(400)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_millis(400)));
    if stream
        .write_all(b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:5000\r\nConnection: close\r\n\r\n")
        .is_err()
    {
        return false;
    }
    let mut buf = [0u8; 1024];
    let n = match stream.read(&mut buf) {
        Ok(n) if n > 0 => n,
        _ => return false,
    };
    let resp = String::from_utf8_lossy(&buf[..n]);
    (resp.starts_with("HTTP/1.1 200") || resp.starts_with("HTTP/1.0 200"))
        && resp.contains("\"status\":\"ok\"")
        && resp.contains("\"version\":")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "windows")]
    purge_stale_webview_cache();

    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::default()
                .level(log::LevelFilter::Info)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![open_devtools, open_logs_folder, open_external_url, stop_backend_server, open_in_external_player])
        .setup(|app| {
            let child = start_backend_server(app.handle());
            app.manage(AppState {
                server_child: Mutex::new(child),
            });

            let app_handle = app.handle().clone();
            std::thread::spawn(move || {
                for _ in 0..80 {
                    std::thread::sleep(std::time::Duration::from_millis(150));
                    if is_drivegram_backend_healthy() {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            if let Ok(url) = tauri::Url::parse("http://127.0.0.1:5000") {
                                let _ = window.navigate(url);
                            }
                        }
                        break;
                    }
                }
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app_handle, event| {
            log::info!("Tauri RunEvent: {:?}", event);
            if let tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    if let Ok(mut lock) = state.server_child.lock() {
                        if let Some(mut child) = lock.take() {
                            let _ = child.kill();
                            let _ = child.wait();
                        }
                    }
                }
            }
        });
}
