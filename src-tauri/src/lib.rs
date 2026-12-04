use std::path::PathBuf;
use tauri::State;

struct LaunchFiles(Vec<String>);

#[tauri::command]
fn get_launch_files(state: State<'_, LaunchFiles>) -> Vec<String> {
    state.0.clone()
}

#[tauri::command]
fn read_local_file(path: String) -> Result<tauri::ipc::Response, String> {
    let pb = PathBuf::from(&path);
    if !pb.is_file() {
        return Err(format!("文件不存在: {}", path));
    }
    let data = std::fs::read(&pb).map_err(|e| format!("读取失败 ({}): {}", path, e))?;
    Ok(tauri::ipc::Response::new(data))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let launch_files: Vec<String> = std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with('-') && PathBuf::from(arg).is_file())
        .collect();

    tauri::Builder::default()
        .manage(LaunchFiles(launch_files))
        .invoke_handler(tauri::generate_handler![get_launch_files, read_local_file])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
