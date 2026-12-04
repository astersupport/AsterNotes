use serde::{Deserialize, Serialize};
use tauri::AppHandle;

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultNode {
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub parent_path: String,
    pub is_dir: bool,
    pub ext: String,
    #[serde(default)]
    pub modified_at: u64,
    #[serde(default)]
    pub size: u64,
    pub children: Vec<VaultNode>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidVaultPicked {
    pub uri: String,
    pub name: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub id: String,
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub ext: String,
    pub original_rel_dir: String,
    pub deleted_at: u64,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedAttachment {
    pub file_name: String,
    pub rel_path: String,
    pub full_path: String,
}

// ==================== Android 端：桥接 VaultSafPlugin.kt ====================
#[cfg(target_os = "android")]
mod mobile {
    use super::*;
    use serde_json::json;
    use std::sync::OnceLock;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};

    static VAULT_PLUGIN: OnceLock<PluginHandle<tauri::Wry>> = OnceLock::new();

    pub fn init_plugin() -> TauriPlugin<tauri::Wry> {
        Builder::<tauri::Wry, ()>::new("vault-saf")
            .setup(|_app, api| {
                let handle =
                    api.register_android_plugin("com.jet.asternotes", "VaultSafPlugin")?;
                let _ = VAULT_PLUGIN.set(handle);
                Ok(())
            })
            .build()
    }

    fn handle() -> Result<&'static PluginHandle<tauri::Wry>, String> {
        VAULT_PLUGIN.get().ok_or_else(|| {
            "VaultSafPlugin 未初始化，请确认已在 lib.rs 中调用 .plugin(vault::init_plugin())"
                .to_string()
        })
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Base64Res {
        bytes_base64: String,
    }

    #[derive(Deserialize)]
    struct PathRes {
        path: String,
    }

    #[derive(Deserialize)]
    struct TrashListRes {
        items: Vec<TrashItem>,
    }

    fn encode_b64(input: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
        for chunk in input.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
            let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
            let triple = (b0 << 16) | (b1 << 8) | b2;
            out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
            out.push(if chunk.len() > 1 {
                TABLE[((triple >> 6) & 0x3F) as usize] as char
            } else {
                '='
            });
            out.push(if chunk.len() > 2 {
                TABLE[(triple & 0x3F) as usize] as char
            } else {
                '='
            });
        }
        out
    }

    fn decode_b64(input: &str) -> Result<Vec<u8>, String> {
        fn val(c: u8) -> Option<u32> {
            match c {
                b'A'..=b'Z' => Some((c - b'A') as u32),
                b'a'..=b'z' => Some((c - b'a' + 26) as u32),
                b'0'..=b'9' => Some((c - b'0' + 52) as u32),
                b'+' => Some(62),
                b'/' => Some(63),
                _ => None,
            }
        }
        let clean: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
        let mut out = Vec::with_capacity(clean.len() / 4 * 3);
        for chunk in clean.chunks(4) {
            if chunk.len() < 4 {
                break;
            }
            let a = val(chunk[0]).ok_or("无效 Base64")?;
            let b = val(chunk[1]).ok_or("无效 Base64")?;
            let c = if chunk[2] == b'=' {
                0
            } else {
                val(chunk[2]).ok_or("无效 Base64")?
            };
            let d = if chunk[3] == b'=' {
                0
            } else {
                val(chunk[3]).ok_or("无效 Base64")?
            };
            let triple = (a << 18) | (b << 12) | (c << 6) | d;
            out.push(((triple >> 16) & 0xFF) as u8);
            if chunk[2] != b'=' {
                out.push(((triple >> 8) & 0xFF) as u8);
            }
            if chunk[3] != b'=' {
                out.push((triple & 0xFF) as u8);
            }
        }
        Ok(out)
    }

    pub fn pick_vault() -> Result<AndroidVaultPicked, String> {
        handle()?
            .run_mobile_plugin("pickVaultTree", json!({}))
            .map_err(|e| e.to_string())
    }

    pub fn scan_tree(root_path: String) -> Result<VaultNode, String> {
        handle()?
            .run_mobile_plugin("scanVaultTree", json!({ "rootPath": root_path }))
            .map_err(|e| e.to_string())
    }

    pub fn read_file(file_path: String) -> Result<Vec<u8>, String> {
        let res: Base64Res = handle()?
            .run_mobile_plugin("readVaultFile", json!({ "filePath": file_path }))
            .map_err(|e| e.to_string())?;
        decode_b64(&res.bytes_base64)
    }

    pub fn write_file(file_path: String, bytes: Vec<u8>) -> Result<String, String> {
        let res: PathRes = handle()?
            .run_mobile_plugin(
                "writeVaultFile",
                json!({ "filePath": file_path, "bytesBase64": encode_b64(&bytes) }),
            )
            .map_err(|e| e.to_string())?;
        Ok(res.path)
    }

    pub fn create_note(
        parent_dir: String,
        base_stem: String,
        ext: String,
        bytes: Vec<u8>,
    ) -> Result<String, String> {
        let res: PathRes = handle()?
            .run_mobile_plugin(
                "createVaultNote",
                json!({
                    "parentDir": parent_dir,
                    "baseStem": base_stem,
                    "ext": ext,
                    "bytesBase64": encode_b64(&bytes)
                }),
            )
            .map_err(|e| e.to_string())?;
        Ok(res.path)
    }

    pub fn create_unique_folder(parent_dir: String, base_name: String) -> Result<String, String> {
        let res: PathRes = handle()?
            .run_mobile_plugin(
                "createUniqueVaultFolder",
                json!({ "parentDir": parent_dir, "baseName": base_name }),
            )
            .map_err(|e| e.to_string())?;
        Ok(res.path)
    }

    pub fn rename_item(old_path: String, new_name: String) -> Result<String, String> {
        let res: PathRes = handle()?
            .run_mobile_plugin(
                "renameVaultItem",
                json!({ "oldPath": old_path, "newName": new_name }),
            )
            .map_err(|e| e.to_string())?;
        Ok(res.path)
    }

    pub fn delete_item(target_path: String) -> Result<(), String> {
        let _: serde_json::Value = handle()?
            .run_mobile_plugin("deleteVaultItem", json!({ "targetPath": target_path }))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn duplicate_file(file_path: String) -> Result<String, String> {
        let res: PathRes = handle()?
            .run_mobile_plugin("duplicateVaultFile", json!({ "filePath": file_path }))
            .map_err(|e| e.to_string())?;
        Ok(res.path)
    }

    pub fn move_item(
        source_path: String,
        source_parent: Option<String>,
        target_dir: String,
    ) -> Result<String, String> {
        let res: PathRes = handle()?
            .run_mobile_plugin(
                "moveVaultItem",
                json!({
                    "sourcePath": source_path,
                    "sourceParent": source_parent,
                    "targetDir": target_dir
                }),
            )
            .map_err(|e| e.to_string())?;
        Ok(res.path)
    }

    pub fn trash_item(
        root_path: String,
        target_path: String,
        source_parent: Option<String>,
        original_rel_dir: Option<String>,
    ) -> Result<TrashItem, String> {
        handle()?
            .run_mobile_plugin(
                "trashVaultItem",
                json!({
                    "rootPath": root_path,
                    "targetPath": target_path,
                    "sourceParent": source_parent,
                    "originalRelDir": original_rel_dir.unwrap_or_default()
                }),
            )
            .map_err(|e| e.to_string())
    }

    pub fn list_trash(root_path: String) -> Result<Vec<TrashItem>, String> {
        let res: TrashListRes = handle()?
            .run_mobile_plugin("listVaultTrash", json!({ "rootPath": root_path }))
            .map_err(|e| e.to_string())?;
        Ok(res.items)
    }

    pub fn restore_trash_item(root_path: String, trash_path: String) -> Result<String, String> {
        let res: PathRes = handle()?
            .run_mobile_plugin(
                "restoreVaultTrashItem",
                json!({ "rootPath": root_path, "trashPath": trash_path }),
            )
            .map_err(|e| e.to_string())?;
        Ok(res.path)
    }

    pub fn delete_trash_item(root_path: String, trash_path: String) -> Result<(), String> {
        let _: serde_json::Value = handle()?
            .run_mobile_plugin(
                "deleteVaultTrashItem",
                json!({ "rootPath": root_path, "trashPath": trash_path }),
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn empty_trash(root_path: String) -> Result<(), String> {
        let _: serde_json::Value = handle()?
            .run_mobile_plugin("emptyVaultTrash", json!({ "rootPath": root_path }))
            .map_err(|e| e.to_string())?;
        Ok(())
    }
	pub fn read_asset(
		  root_path: String,
		  doc_path: String,
		  doc_parent: Option<String>,
		  source_ref: String,
	  ) -> Result<Vec<u8>, String> {
		  let res: Base64Res = handle()?
			  .run_mobile_plugin(
				  "readVaultAsset",
				  json!({
					  "rootPath": root_path,
					  "docPath": doc_path,
					  "docParent": doc_parent,
					  "sourceRef": source_ref
				  }),
			  )
			  .map_err(|e| e.to_string())?;
		  decode_b64(&res.bytes_base64)
	  }
	  
	pub fn open_asset(
        root_path: String,
        doc_path: String,
        doc_parent: Option<String>,
        source_ref: String,
    ) -> Result<String, String> {
        #[derive(Deserialize)]
        struct NameRes {
            name: String,
        }
        let res: NameRes = handle()?
            .run_mobile_plugin(
                "openVaultAsset",
                json!({
                    "rootPath": root_path,
                    "docPath": doc_path,
                    "docParent": doc_parent,
                    "sourceRef": source_ref
                }),
            )
            .map_err(|e| e.to_string())?;
        Ok(res.name)
    }  
	  
	pub fn save_attachment(
        root_path: String,
        doc_path: String,
        doc_parent: Option<String>,
        file_name: String,
        bytes: Vec<u8>,
    ) -> Result<SavedAttachment, String> {
        handle()?
            .run_mobile_plugin(
                "saveVaultAttachment",
                json!({
                    "rootPath": root_path,
                    "docPath": doc_path,
                    "docParent": doc_parent,
                    "fileName": file_name,
                    "bytesBase64": encode_b64(&bytes)
                }),
            )
            .map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "android")]
pub use mobile::init_plugin;

#[cfg(not(target_os = "android"))]
pub fn init_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::<tauri::Wry, ()>::new("vault-saf").build()
}

// ==================== 桌面端：std::fs 实现 ====================
#[cfg(not(target_os = "android"))]
mod desktop {
    use super::*;
    use std::collections::hash_map::DefaultHasher;
    use std::collections::HashMap;
    use std::fs;
    use std::hash::{Hash, Hasher};
    use std::path::{Component, Path, PathBuf};
    use std::process::Command;
    use std::sync::Mutex;
    use std::thread;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use tauri::Emitter;

    const TRASH_DIR_NAME: &str = ".trash";
    const TRASH_META_FILE: &str = ".trash-meta.json";

    static WATCHED_ROOT: Mutex<Option<String>> = Mutex::new(None);
    static WATCHER_STARTED: Mutex<bool> = Mutex::new(false);

    #[derive(Debug, Serialize, Deserialize, Default)]
    #[serde(rename_all = "camelCase")]
    struct TrashMetaEntry {
        original_name: String,
        original_rel_dir: String,
        deleted_at: u64,
        is_dir: bool,
    }

    #[derive(Debug, Serialize, Deserialize, Default)]
    struct TrashMetaFile {
        #[serde(default)]
        items: HashMap<String, TrashMetaEntry>,
    }

    fn now_millis() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn is_supported_file(path: &Path) -> Option<String> {
        let ext = path.extension()?.to_str()?.to_ascii_lowercase();
        if ext == "textpack" || ext == "md" || ext == "markdown" {
            Some(ext)
        } else {
            None
        }
    }

    fn scan_dir_recursive(dir: &Path, parent_str: &str, depth: usize) -> Vec<VaultNode> {
        if depth > 12 {
            return Vec::new();
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return Vec::new();
        };
        let mut dirs = Vec::new();
        let mut files = Vec::new();

        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let path_str = path.to_string_lossy().to_string();
			  let (modified_at, size) = fs::metadata(&path)
				  .map(|m| {
					  let mtime = m
						  .modified()
						  .ok()
						  .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
						  .map(|d| d.as_millis() as u64)
						  .unwrap_or(0);
					  (mtime, if m.is_file() { m.len() } else { 0 })
				  })
				  .unwrap_or((0, 0));

			  if path.is_dir() {
				  let children = scan_dir_recursive(&path, &path_str, depth + 1);
				  dirs.push(VaultNode {
					  name,
					  path: path_str,
					  parent_path: parent_str.to_string(),
					  is_dir: true,
					  ext: String::new(),
					  modified_at,
					  size: 0,
					  children,
				  });
			  } else if let Some(ext) = is_supported_file(&path) {
				  files.push(VaultNode {
					  name,
					  path: path_str,
					  parent_path: parent_str.to_string(),
					  is_dir: false,
					  ext,
					  modified_at,
					  size,
					  children: Vec::new(),
				  });
			  }
        }
        dirs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        files.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        dirs.extend(files);
        dirs
    }

    fn compute_dir_fingerprint(dir: &Path, depth: usize, hasher: &mut DefaultHasher) {
        if depth > 12 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
        paths.sort();
        for path in paths {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            name.hash(hasher);
            if let Ok(meta) = fs::metadata(&path) {
                meta.is_dir().hash(hasher);
                meta.len().hash(hasher);
                if let Ok(mtime) = meta.modified() {
                    if let Ok(dur) = mtime.duration_since(UNIX_EPOCH) {
                        dur.as_secs().hash(hasher);
                    }
                }
            }
            if path.is_dir() {
                compute_dir_fingerprint(&path, depth + 1, hasher);
            }
        }
    }

    fn ensure_watcher_running(app: AppHandle) {
        let mut started = WATCHER_STARTED.lock().unwrap();
        if *started {
            return;
        }
        *started = true;
        thread::spawn(move || {
            let mut last_root = String::new();
            let mut last_hash: u64 = 0;
            loop {
                thread::sleep(Duration::from_millis(1200));
                let Some(root_str) = WATCHED_ROOT.lock().unwrap().clone() else {
                    continue;
                };
                let root_path = Path::new(&root_str);
                if !root_path.exists() {
                    continue;
                }
                let mut hasher = DefaultHasher::new();
                compute_dir_fingerprint(root_path, 0, &mut hasher);
                let current_hash = hasher.finish();
                if root_str != last_root {
                    last_root = root_str;
                    last_hash = current_hash;
                } else if current_hash != last_hash {
                    last_hash = current_hash;
                    let _ = app.emit("vault://changed", ());
                }
            }
        });
    }

    fn read_trash_meta(trash_dir: &Path) -> TrashMetaFile {
        let meta_path = trash_dir.join(TRASH_META_FILE);
        fs::read_to_string(meta_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<TrashMetaFile>(&raw).ok())
            .unwrap_or_default()
    }

    fn write_trash_meta(trash_dir: &Path, meta: &TrashMetaFile) -> Result<(), String> {
        let meta_path = trash_dir.join(TRASH_META_FILE);
        let serialized =
            serde_json::to_string_pretty(meta).map_err(|e| format!("序列化回收站元信息失败: {}", e))?;
        fs::write(meta_path, serialized).map_err(|e| format!("写入回收站元信息失败: {}", e))
    }

    fn split_name_ext(name: &str, is_dir: bool) -> (&str, &str) {
        if is_dir {
            return (name, "");
        }
        if let Some(dot) = name.rfind('.') {
            if dot > 0 {
                return (&name[..dot], &name[dot..]);
            }
        }
        (name, "")
    }

    fn unique_name_in_dir(
        dir: &Path,
        desired: &str,
        is_dir: bool,
        restore_label: Option<&str>,
    ) -> String {
        if !dir.join(desired).exists() {
            return desired.to_string();
        }
        let (stem, ext) = split_name_ext(desired, is_dir);
        let mut idx = 1usize;
        loop {
            let candidate = match restore_label {
                Some(tag) if idx == 1 => format!("{} ({}){}", stem, tag, ext),
                Some(tag) => format!("{} ({} {}){}", stem, tag, idx, ext),
                None => format!("{} ({}){}", stem, idx + 1, ext),
            };
            if !dir.join(&candidate).exists() {
                return candidate;
            }
            idx += 1;
        }
    }

    fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
        if src.is_dir() {
            fs::create_dir_all(dst).map_err(|e| format!("创建目录失败: {}", e))?;
            for entry in fs::read_dir(src).map_err(|e| format!("读取目录失败: {}", e))?.flatten() {
                copy_recursive(&entry.path(), &dst.join(entry.file_name()))?;
            }
        } else {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {}", e))?;
            }
            fs::copy(src, dst).map_err(|e| format!("复制文件失败: {}", e))?;
        }
        Ok(())
    }

    fn move_path_any(src: &Path, dst: &Path) -> Result<(), String> {
        if fs::rename(src, dst).is_ok() {
            return Ok(());
        }
        copy_recursive(src, dst)?;
        if src.is_dir() {
            fs::remove_dir_all(src).map_err(|e| format!("清理原文件夹失败: {}", e))?;
        } else {
            fs::remove_file(src).map_err(|e| format!("清理原文件失败: {}", e))?;
        }
        Ok(())
    }

    fn normalize_rel_dir(raw: &str) -> String {
        raw.replace('\\', "/")
            .split('/')
            .filter(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
            .collect::<Vec<_>>()
            .join("/")
    }

    fn resolve_direct_trash_entry(root_path: &str, trash_path: &str) -> Result<(PathBuf, PathBuf, String), String> {
        let trash_dir = Path::new(root_path).join(TRASH_DIR_NAME);
        let entry = PathBuf::from(trash_path);
        if !trash_dir.is_dir() || !entry.exists() {
            return Err("回收站中找不到该项目".to_string());
        }
        let canon_trash = fs::canonicalize(&trash_dir).unwrap_or_else(|_| trash_dir.clone());
        let canon_entry = fs::canonicalize(&entry).unwrap_or_else(|_| entry.clone());
        if canon_entry.parent() != Some(canon_trash.as_path()) {
            return Err("拒绝操作回收站目录外的路径".to_string());
        }
        let stored_name = entry
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("无效的回收站文件名")?
            .to_string();
        if stored_name == TRASH_META_FILE {
            return Err("无法直接操作回收站索引文件".to_string());
        }
        Ok((trash_dir, entry, stored_name))
    }

    pub fn scan_tree(app: AppHandle, root_path: String) -> Result<VaultNode, String> {
        let root = Path::new(&root_path);
        if !root.exists() || !root.is_dir() {
            return Err(format!("仓库目录不存在或无法访问: {}", root_path));
        }
        *WATCHED_ROOT.lock().unwrap() = Some(root_path.clone());
        ensure_watcher_running(app);
        let root_name = root
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or(&root_path)
            .to_string();
        let children = scan_dir_recursive(root, &root_path, 0);
        Ok(VaultNode {
          name: root_name,
          path: root_path,
          parent_path: String::new(),
          is_dir: true,
          ext: String::new(),
          modified_at: 0,
          size: 0,
          children,
        })
    }

    pub fn read_file(file_path: String) -> Result<Vec<u8>, String> {
        fs::read(&file_path).map_err(|e| format!("读取文件失败: {}", e))
    }

    pub fn write_file(file_path: String, bytes: Vec<u8>) -> Result<String, String> {
        let target = Path::new(&file_path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建父目录失败: {}", e))?;
        }
        fs::write(target, bytes).map_err(|e| format!("写入文件失败: {}", e))?;
        Ok(file_path)
    }

    pub fn create_note(
        parent_dir: String,
        base_stem: String,
        ext: String,
        bytes: Vec<u8>,
    ) -> Result<String, String> {
        let parent = Path::new(&parent_dir);
        let stem_base = if base_stem.trim().is_empty() {
            "未命名"
        } else {
            base_stem.trim()
        };
        let mut candidate = parent.join(format!("{}.{}", stem_base, ext));
        let mut idx = 1;
        while candidate.exists() {
            candidate = parent.join(format!("{} {}.{}", stem_base, idx, ext));
            idx += 1;
        }
        fs::write(&candidate, bytes).map_err(|e| format!("创建笔记失败: {}", e))?;
        Ok(candidate.to_string_lossy().to_string())
    }

    pub fn create_unique_folder(parent_dir: String, base_name: String) -> Result<String, String> {
        let base = if base_name.trim().is_empty() {
            "未命名文件夹"
        } else {
            base_name.trim()
        };
        let parent = Path::new(&parent_dir);
        let mut candidate = parent.join(base);
        let mut idx = 1;
        while candidate.exists() {
            candidate = parent.join(format!("{} {}", base, idx));
            idx += 1;
        }
        fs::create_dir_all(&candidate).map_err(|e| format!("创建文件夹失败: {}", e))?;
        Ok(candidate.to_string_lossy().to_string())
    }

    pub fn rename_item(old_path: String, new_name: String) -> Result<String, String> {
        let trimmed = new_name.trim();
        if trimmed.is_empty() || trimmed.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|']) {
            return Err("名称包含非法字符或为空".to_string());
        }
        let old = Path::new(&old_path);
        let parent = old.parent().ok_or("无法获取父目录")?;
        let final_name = if old.is_file() {
            let old_ext = old.extension().and_then(|e| e.to_str()).unwrap_or("");
            if !old_ext.is_empty()
                && !trimmed
                    .to_lowercase()
                    .ends_with(&format!(".{}", old_ext.to_lowercase()))
            {
                format!("{}.{}", trimmed, old_ext)
            } else {
                trimmed.to_string()
            }
        } else {
            trimmed.to_string()
        };
        let target = parent.join(&final_name);
        if target == old {
            return Ok(old_path);
        }
        if target.exists() {
            return Err("目标名称已存在".to_string());
        }
        fs::rename(old, &target).map_err(|e| format!("重命名失败: {}", e))?;
        Ok(target.to_string_lossy().to_string())
    }

    pub fn delete_item(target_path: String) -> Result<(), String> {
        let target = Path::new(&target_path);
        if !target.exists() {
            return Ok(());
        }
        if target.is_dir() {
            fs::remove_dir_all(target).map_err(|e| format!("删除文件夹失败: {}", e))?;
        } else {
            fs::remove_file(target).map_err(|e| format!("删除文件失败: {}", e))?;
        }
        Ok(())
    }

    pub fn duplicate_file(file_path: String) -> Result<String, String> {
        let src = Path::new(&file_path);
        let parent = src.parent().ok_or("无法获取父目录")?;
        let stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("笔记");
        let ext = src.extension().and_then(|e| e.to_str()).unwrap_or("textpack");
        let mut idx = 1;
        let mut candidate = parent.join(format!("{} 副本.{}", stem, ext));
        while candidate.exists() {
            idx += 1;
            candidate = parent.join(format!("{} 副本 {}.{}", stem, idx, ext));
        }
        fs::copy(src, &candidate).map_err(|e| format!("创建副本失败: {}", e))?;
        Ok(candidate.to_string_lossy().to_string())
    }

    pub fn move_item(source_path: String, target_dir: String) -> Result<String, String> {
        let src = Path::new(&source_path);
        let dst_dir = Path::new(&target_dir);
        let file_name = src.file_name().ok_or("无效的源路径")?;
        let dst = dst_dir.join(file_name);
        if src == dst {
            return Ok(source_path);
        }
        if dst.exists() {
            return Err("目标文件夹中已存在同名项目".to_string());
        }
        fs::rename(src, &dst).map_err(|e| format!("移动失败: {}", e))?;
        Ok(dst.to_string_lossy().to_string())
    }

    pub fn trash_item(
        root_path: String,
        target_path: String,
        original_rel_dir: Option<String>,
    ) -> Result<TrashItem, String> {
        let root = Path::new(&root_path);
        let target = Path::new(&target_path);
        if !root.is_dir() {
            return Err("仓库目录不存在".to_string());
        }
        if !target.exists() {
            return Err("目标项目不存在".to_string());
        }
        let trash_dir = root.join(TRASH_DIR_NAME);
        if target == root || target == trash_dir {
            return Err("无法删除仓库根目录或回收站目录".to_string());
        }
        fs::create_dir_all(&trash_dir).map_err(|e| format!("创建 .trash 目录失败: {}", e))?;

        let is_dir = target.is_dir();
        let orig_name = target
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("无效的文件名")?
            .to_string();

        let rel_dir = match original_rel_dir.filter(|s| !s.trim().is_empty()) {
            Some(s) => normalize_rel_dir(&s),
            None => target
                .parent()
                .and_then(|p| p.strip_prefix(root).ok())
                .map(|p| normalize_rel_dir(&p.to_string_lossy()))
                .unwrap_or_default(),
        };

        let stored_name = unique_name_in_dir(&trash_dir, &orig_name, is_dir, None);
        let dest = trash_dir.join(&stored_name);
        move_path_any(target, &dest)?;

        let deleted_at = now_millis();
        let mut meta = read_trash_meta(&trash_dir);
        meta.items.insert(
            stored_name.clone(),
            TrashMetaEntry {
                original_name: orig_name.clone(),
                original_rel_dir: rel_dir.clone(),
                deleted_at,
                is_dir,
            },
        );
        let _ = write_trash_meta(&trash_dir, &meta);

        let ext = if is_dir {
            String::new()
        } else {
            Path::new(&orig_name)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase()
        };

        Ok(TrashItem {
            id: stored_name,
            name: orig_name,
            path: dest.to_string_lossy().to_string(),
            is_dir,
            ext,
            original_rel_dir: rel_dir,
            deleted_at,
        })
    }

    pub fn list_trash(root_path: String) -> Result<Vec<TrashItem>, String> {
        let trash_dir = Path::new(&root_path).join(TRASH_DIR_NAME);
        if !trash_dir.is_dir() {
            return Ok(Vec::new());
        }
        let meta = read_trash_meta(&trash_dir);
        let entries = fs::read_dir(&trash_dir).map_err(|e| format!("读取回收站失败: {}", e))?;
        let mut items = Vec::new();

        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(stored_name) = entry.file_name().into_string() else {
                continue;
            };
            if stored_name.starts_with('.') {
                continue;
            }
            let is_dir = path.is_dir();
            let fallback_ts = fs::metadata(&path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);

            let (name, original_rel_dir, deleted_at) = match meta.items.get(&stored_name) {
                Some(m) => (
                    if m.original_name.is_empty() {
                        stored_name.clone()
                    } else {
                        m.original_name.clone()
                    },
                    m.original_rel_dir.clone(),
                    if m.deleted_at > 0 { m.deleted_at } else { fallback_ts },
                ),
                None => (stored_name.clone(), String::new(), fallback_ts),
            };

            let ext = if is_dir {
                String::new()
            } else {
                Path::new(&name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
            };

            items.push(TrashItem {
                id: stored_name,
                name,
                path: path.to_string_lossy().to_string(),
                is_dir,
                ext,
                original_rel_dir,
                deleted_at,
            });
        }

        items.sort_by(|a, b| b.deleted_at.cmp(&a.deleted_at));
        Ok(items)
    }

    pub fn restore_trash_item(root_path: String, trash_path: String) -> Result<String, String> {
        let (trash_dir, entry, stored_name) = resolve_direct_trash_entry(&root_path, &trash_path)?;
        let is_dir = entry.is_dir();
        let mut meta = read_trash_meta(&trash_dir);
        let entry_meta = meta.items.get(&stored_name);

        let orig_name = entry_meta
            .map(|m| m.original_name.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&stored_name)
            .to_string();
        let rel_dir = entry_meta
            .map(|m| m.original_rel_dir.as_str())
            .unwrap_or("");

        let mut dest_dir = PathBuf::from(&root_path);
        for comp in Path::new(&normalize_rel_dir(rel_dir)).components() {
            if let Component::Normal(seg) = comp {
                dest_dir.push(seg);
            }
        }
        fs::create_dir_all(&dest_dir).map_err(|e| format!("重建原目录失败: {}", e))?;

        let dest_name = unique_name_in_dir(&dest_dir, &orig_name, is_dir, Some("恢复"));
        let dest_path = dest_dir.join(&dest_name);
        move_path_any(&entry, &dest_path)?;

        meta.items.remove(&stored_name);
        let _ = write_trash_meta(&trash_dir, &meta);

        Ok(dest_path.to_string_lossy().to_string())
    }

    pub fn delete_trash_item(root_path: String, trash_path: String) -> Result<(), String> {
        let (trash_dir, entry, stored_name) = resolve_direct_trash_entry(&root_path, &trash_path)?;
        if entry.is_dir() {
            fs::remove_dir_all(&entry).map_err(|e| format!("彻底删除文件夹失败: {}", e))?;
        } else {
            fs::remove_file(&entry).map_err(|e| format!("彻底删除文件失败: {}", e))?;
        }
        let mut meta = read_trash_meta(&trash_dir);
        if meta.items.remove(&stored_name).is_some() {
            let _ = write_trash_meta(&trash_dir, &meta);
        }
        Ok(())
    }

    pub fn empty_trash(root_path: String) -> Result<(), String> {
        let trash_dir = Path::new(&root_path).join(TRASH_DIR_NAME);
        if !trash_dir.is_dir() {
            return Ok(());
        }
        for entry in fs::read_dir(&trash_dir)
            .map_err(|e| format!("读取回收站失败: {}", e))?
            .flatten()
        {
            let path = entry.path();
            if path.is_dir() {
                fs::remove_dir_all(&path).map_err(|e| format!("清空文件夹失败: {}", e))?;
            } else {
                fs::remove_file(&path).map_err(|e| format!("清空文件失败: {}", e))?;
            }
        }
        Ok(())
    }

    pub fn reveal(target_path: String) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            Command::new("explorer")
                .args(["/select,", &target_path])
                .spawn()
                .map_err(|e| format!("打开资源管理器失败: {}", e))?;
        }
        Ok(())
    }
	
	fn percent_decode_utf8(input: &str) -> String {
      let bytes = input.as_bytes();
      let mut out = Vec::with_capacity(bytes.len());
      let mut i = 0;
      while i < bytes.len() {
          if bytes[i] == b'%' && i + 2 < bytes.len() {
              if let (Some(h), Some(l)) = (
                  (bytes[i + 1] as char).to_digit(16),
                  (bytes[i + 2] as char).to_digit(16),
              ) {
                  out.push(((h << 4) | l) as u8);
                  i += 3;
                  continue;
              }
          }
          out.push(bytes[i]);
          i += 1;
      }
      String::from_utf8(out).unwrap_or_else(|_| input.to_string())
    }

    fn find_file_by_name_recursive(dir: &Path, target_lower: &str, depth: usize) -> Option<PathBuf> {
      if depth > 8 {
          return None;
      }
      let Ok(entries) = fs::read_dir(dir) else {
          return None;
      };
      let mut subdirs = Vec::new();
      for entry in entries.flatten() {
          let path = entry.path();
          let Some(name) = entry.file_name().to_str().map(|s| s.to_string()) else {
              continue;
          };
          if name.starts_with('.') {
              continue;
          }
          if path.is_file() {
              if name.to_lowercase() == target_lower {
                  return Some(path);
              }
          } else if path.is_dir() {
              subdirs.push(path);
          }
      }
      for sub in subdirs {
          if let Some(hit) = find_file_by_name_recursive(&sub, target_lower, depth + 1) {
              return Some(hit);
          }
      }
      None
    }

    fn resolve_asset_path(
        root_path: &str,
        doc_path: &str,
        source_ref: &str,
    ) -> Result<PathBuf, String> {
        let root = Path::new(root_path);
        if !root.is_dir() {
            return Err("仓库目录不存在".to_string());
        }
        let canon_root = fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        let doc_dir = Path::new(doc_path)
            .parent()
            .filter(|p| p.is_dir())
            .unwrap_or(root);

        let raw_clean = source_ref
            .trim()
            .trim_start_matches('<')
            .trim_end_matches('>')
            .split(&['?', '#'][..])
            .next()
            .unwrap_or("")
            .trim()
            .replace('\\', "/");
        if raw_clean.is_empty() {
            return Err("附件路径为空".to_string());
        }

        let decoded = percent_decode_utf8(&raw_clean);
        let rel_decoded = decoded.trim_start_matches("./");
        let rel_raw = raw_clean.trim_start_matches("./");

        let mut candidates: Vec<PathBuf> = vec![
            doc_dir.join(rel_decoded),
            doc_dir.join(rel_raw),
            root.join(rel_decoded.trim_start_matches('/')),
            root.join(rel_raw.trim_start_matches('/')),
        ];

        let file_name = rel_decoded.rsplit('/').next().unwrap_or(rel_decoded);
        if !file_name.is_empty() {
            const COMMON_DIRS: &[&str] = &[
                "附件",
                "attachments",
                "Attachments",
                "assets",
                "Assets",
                "images",
                "img",
                "media",
            ];
            for dir_name in COMMON_DIRS {
                candidates.push(doc_dir.join(dir_name).join(file_name));
                candidates.push(root.join(dir_name).join(file_name));
            }
        }

        let resolve_inside_root = |path: &Path| -> Option<PathBuf> {
            let canon = fs::canonicalize(path).ok()?;
            if canon.starts_with(&canon_root) {
                Some(canon)
            } else {
                None
            }
        };

        for cand in candidates {
            if cand.is_file() {
                if let Some(canon) = resolve_inside_root(&cand) {
                    return Ok(canon);
                }
            }
        }

        if !file_name.is_empty() {
            let target_lower = file_name.to_lowercase();
            if let Some(hit) = find_file_by_name_recursive(doc_dir, &target_lower, 0)
                .or_else(|| find_file_by_name_recursive(root, &target_lower, 0))
            {
                if let Some(canon) = resolve_inside_root(&hit) {
                    return Ok(canon);
                }
            }
        }

        Err(format!("找不到附件: {}", file_name))
    }

		pub fn read_asset(
			root_path: String,
			doc_path: String,
			source_ref: String,
		) -> Result<Vec<u8>, String> {
			let resolved = resolve_asset_path(&root_path, &doc_path, &source_ref)?;
			fs::read(&resolved).map_err(|e| format!("读取附件失败: {}", e))
		}

		pub fn open_asset(
			root_path: String,
			doc_path: String,
			source_ref: String,
		) -> Result<String, String> {
			let resolved = resolve_asset_path(&root_path, &doc_path, &source_ref)?;
			let file_name = resolved
				.file_name()
				.and_then(|n| n.to_str())
				.unwrap_or("附件")
				.to_string();

			let raw = resolved.to_string_lossy().to_string();
			#[cfg(target_os = "windows")]
			{
				let clean_path = raw
					.strip_prefix(r"\\?\UNC\")
					.map(|rest| format!(r"\\{}", rest))
					.or_else(|| raw.strip_prefix(r"\\?\").map(|s| s.to_string()))
					.unwrap_or(raw);
				Command::new("explorer")
					.arg(&clean_path)
					.spawn()
					.map_err(|e| format!("调用系统程序打开附件失败: {}", e))?;
			}
			#[cfg(target_os = "macos")]
			{
				Command::new("open")
					.arg(&raw)
					.spawn()
					.map_err(|e| format!("调用系统程序打开附件失败: {}", e))?;
			}
			#[cfg(all(unix, not(target_os = "macos")))]
			{
				Command::new("xdg-open")
					.arg(&raw)
					.spawn()
					.map_err(|e| format!("调用系统程序打开附件失败: {}", e))?;
			}

			Ok(file_name)
		}
		
	pub fn save_attachment(
        root_path: String,
        doc_path: String,
        file_name: String,
        bytes: Vec<u8>,
    ) -> Result<SavedAttachment, String> {
        let root = Path::new(&root_path);
        if !root.is_dir() {
            return Err("仓库目录不存在".to_string());
        }
        let base_dir = Path::new(&doc_path)
            .parent()
            .filter(|p| p.is_dir())
            .unwrap_or(root);
        let attach_dir = base_dir.join("附件");
        fs::create_dir_all(&attach_dir).map_err(|e| format!("创建附件目录失败: {}", e))?;

        let cleaned: String = file_name
            .trim()
            .chars()
            .map(|c| {
                if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let safe_name = if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
            "附件".to_string()
        } else {
            cleaned
        };

        let final_name = unique_name_in_dir(&attach_dir, &safe_name, false, None);
        let dest = attach_dir.join(&final_name);
        fs::write(&dest, bytes).map_err(|e| format!("写入附件失败: {}", e))?;

        Ok(SavedAttachment {
            rel_path: format!("附件/{}", final_name),
            file_name: final_name,
            full_path: dest.to_string_lossy().to_string(),
        })
    }
}

// ==================== 统一暴露给前端的 Tauri Commands ====================

#[tauri::command]
pub fn pick_android_vault() -> Result<AndroidVaultPicked, String> {
    #[cfg(target_os = "android")]
    {
        mobile::pick_vault()
    }
    #[cfg(not(target_os = "android"))]
    {
        Err("仅 Android 端支持 SAF 目录选择".to_string())
    }
}

#[tauri::command]
pub fn scan_vault_tree(app: AppHandle, root_path: String) -> Result<VaultNode, String> {
    #[cfg(target_os = "android")]
    {
        let _ = app;
        mobile::scan_tree(root_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::scan_tree(app, root_path)
    }
}

#[tauri::command]
pub fn read_vault_file(file_path: String) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "android")]
    {
        mobile::read_file(file_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::read_file(file_path)
    }
}

#[tauri::command]
pub fn write_vault_file(file_path: String, bytes: Vec<u8>) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::write_file(file_path, bytes)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::write_file(file_path, bytes)
    }
}

#[tauri::command]
pub fn create_vault_note(
    parent_dir: String,
    base_stem: String,
    ext: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::create_note(parent_dir, base_stem, ext, bytes)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::create_note(parent_dir, base_stem, ext, bytes)
    }
}

#[tauri::command]
pub fn create_unique_vault_folder(parent_dir: String, base_name: String) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::create_unique_folder(parent_dir, base_name)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::create_unique_folder(parent_dir, base_name)
    }
}

#[tauri::command]
pub fn rename_vault_item(old_path: String, new_name: String) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::rename_item(old_path, new_name)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::rename_item(old_path, new_name)
    }
}

#[tauri::command]
pub fn delete_vault_item(target_path: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        mobile::delete_item(target_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::delete_item(target_path)
    }
}

#[tauri::command]
pub fn duplicate_vault_file(file_path: String) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::duplicate_file(file_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::duplicate_file(file_path)
    }
}

#[tauri::command]
pub fn move_vault_item(
    source_path: String,
    source_parent: Option<String>,
    target_dir: String,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::move_item(source_path, source_parent, target_dir)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = source_parent;
        desktop::move_item(source_path, target_dir)
    }
}

#[tauri::command]
pub fn trash_vault_item(
    root_path: String,
    target_path: String,
    source_parent: Option<String>,
    original_rel_dir: Option<String>,
) -> Result<TrashItem, String> {
    #[cfg(target_os = "android")]
    {
        mobile::trash_item(root_path, target_path, source_parent, original_rel_dir)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = source_parent;
        desktop::trash_item(root_path, target_path, original_rel_dir)
    }
}

#[tauri::command]
pub fn list_vault_trash(root_path: String) -> Result<Vec<TrashItem>, String> {
    #[cfg(target_os = "android")]
    {
        mobile::list_trash(root_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::list_trash(root_path)
    }
}

#[tauri::command]
pub fn restore_vault_trash_item(root_path: String, trash_path: String) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::restore_trash_item(root_path, trash_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::restore_trash_item(root_path, trash_path)
    }
}

#[tauri::command]
pub fn delete_vault_trash_item(root_path: String, trash_path: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        mobile::delete_trash_item(root_path, trash_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::delete_trash_item(root_path, trash_path)
    }
}

#[tauri::command]
pub fn empty_vault_trash(root_path: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        mobile::empty_trash(root_path)
    }
    #[cfg(not(target_os = "android"))]
    {
        desktop::empty_trash(root_path)
    }
}

#[tauri::command]
pub fn read_vault_asset(
    root_path: String,
    doc_path: String,
    doc_parent: Option<String>,
    source_ref: String,
) -> Result<Vec<u8>, String> {
    #[cfg(target_os = "android")]
    {
        mobile::read_asset(root_path, doc_path, doc_parent, source_ref)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = doc_parent;
        desktop::read_asset(root_path, doc_path, source_ref)
    }
}


#[tauri::command]
pub fn reveal_in_explorer(target_path: String) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        desktop::reveal(target_path)
    }
    #[cfg(target_os = "android")]
    {
        let _ = target_path;
        Ok(())
    }
}

#[tauri::command]
pub fn open_vault_asset(
    root_path: String,
    doc_path: String,
    doc_parent: Option<String>,
    source_ref: String,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        mobile::open_asset(root_path, doc_path, doc_parent, source_ref)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = doc_parent;
        desktop::open_asset(root_path, doc_path, source_ref)
    }
}

#[tauri::command]
pub fn save_vault_attachment(
    root_path: String,
    doc_path: String,
    doc_parent: Option<String>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<SavedAttachment, String> {
    #[cfg(target_os = "android")]
    {
        mobile::save_attachment(root_path, doc_path, doc_parent, file_name, bytes)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = doc_parent;
        desktop::save_attachment(root_path, doc_path, file_name, bytes)
    }
}