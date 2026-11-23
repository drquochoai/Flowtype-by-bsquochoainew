// Read the Electron build's key vault (%APPDATA%\FlowType\keys.dat).
// Electron's safeStorage on Windows = Chromium os_crypt: "v10" + 12-byte nonce +
// AES-256-GCM(ciphertext+tag); the AES key sits in "Local State"
// (os_crypt.encrypted_key = base64("DPAPI" + DPAPI-protected key)).

use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use base64::Engine;
use serde_json::Value;
use std::fs;
use std::path::Path;

pub fn read(electron_dir: &Path) -> Result<Vec<Value>, String> {
    let blob = fs::read(electron_dir.join("keys.dat")).map_err(|_| "không có keys.dat của bản Electron".to_string())?;
    let plain = if blob.starts_with(b"v10") || blob.starts_with(b"v11") {
        let ls: Value = serde_json::from_str(&fs::read_to_string(electron_dir.join("Local State")).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let enc = ls["os_crypt"]["encrypted_key"].as_str().ok_or("Local State thiếu os_crypt.encrypted_key")?;
        let raw = base64::engine::general_purpose::STANDARD.decode(enc).map_err(|e| e.to_string())?;
        let raw = raw.strip_prefix(b"DPAPI").ok_or("khóa không phải DPAPI")?;
        let key = crate::dpapi::unprotect(raw).ok_or("DPAPI không mở được khóa")?;
        let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
        if blob.len() < 3 + 12 + 16 {
            return Err("keys.dat quá ngắn".into());
        }
        cipher.decrypt(Nonce::from_slice(&blob[3..15]), &blob[15..]).map_err(|_| "giải mã AES-GCM thất bại".to_string())?
    } else {
        crate::dpapi::unprotect(&blob).ok_or("DPAPI không mở được keys.dat")?
    };
    let v: Value = serde_json::from_slice(&plain).map_err(|e| e.to_string())?;
    Ok(v.as_array().cloned().unwrap_or_default())
}
