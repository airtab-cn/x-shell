use crate::storage::{error, PasswordSession, Result};
use ring::{aead, pbkdf2};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    num::NonZeroU32,
    path::Path,
};
use zeroize::Zeroizing;

// Both versions use magic/version, a 16-byte salt, a 12-byte nonce, then ciphertext and GCM tag.
const MAGIC: &[u8] = b"XSHELL\x01";
const MAGIC_MULTIPLE_GROUPS: &[u8] = b"XSHELL\x02";
const SALT_END: usize = MAGIC.len() + 16;
const HEADER_LEN: usize = SALT_END + aead::NONCE_LEN;
const MAX_FILE_BYTES: usize = 8 * 1024 * 1024;
const ITERATIONS: NonZeroU32 = NonZeroU32::new(600_000).unwrap();

pub fn validate_export_password(password: &str) -> Result<()> {
    validate_password_length(password)?;
    if password.chars().count() < 12 {
        return Err("导出密码至少需要 12 个字符。".into());
    }
    Ok(())
}

pub fn validate_password_length(password: &str) -> Result<()> {
    if password.is_empty() || password.len() > 4096 {
        return Err("请输入有效的导出密码。".into());
    }
    Ok(())
}

fn key_and_nonce(header: &[u8], password: &str) -> Result<(aead::LessSafeKey, aead::Nonce)> {
    let mut key = Zeroizing::new([0u8; 32]);
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        ITERATIONS,
        &header[MAGIC.len()..SALT_END],
        password.as_bytes(),
        key.as_mut(),
    );
    let key = aead::UnboundKey::new(&aead::AES_256_GCM, key.as_ref()).map_err(error)?;
    let nonce = aead::Nonce::try_assume_unique_for_key(&header[SALT_END..]).map_err(error)?;
    Ok((aead::LessSafeKey::new(key), nonce))
}

pub fn export(path: &Path, password: &str, sessions: &[PasswordSession]) -> Result<()> {
    if sessions.is_empty() {
        return Err("没有可导出的账号密码会话。".into());
    }
    let mut payload = Zeroizing::new(serde_json::to_vec(sessions).map_err(error)?);
    if HEADER_LEN + payload.len() + aead::AES_256_GCM.tag_len() > MAX_FILE_BYTES {
        return Err("会话备份超过 8 MB。".into());
    }
    let mut header = [0u8; HEADER_LEN];
    let version = if sessions.iter().any(|session| session.groups.is_some()) {
        MAGIC_MULTIPLE_GROUPS
    } else {
        MAGIC
    };
    header[..MAGIC.len()].copy_from_slice(version);
    getrandom::fill(&mut header[MAGIC.len()..]).map_err(error)?;
    let (key, nonce) = key_and_nonce(&header, password)?;
    key.seal_in_place_append_tag(nonce, aead::Aad::from(header), &mut *payload)
        .map_err(|_| "无法加密会话备份。".to_string())?;

    let temporary = path.with_file_name(format!(".x-shell-{}.part", uuid::Uuid::new_v4()));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(error)?;
    let written = file
        .write_all(&header)
        .and_then(|()| file.write_all(&payload))
        .and_then(|()| file.sync_all());
    drop(file);
    let result = written.and_then(|()| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result.map_err(error)
}

pub fn import(path: &Path, password: &str) -> Result<Vec<PasswordSession>> {
    if !path.metadata().map_err(error)?.is_file() {
        return Err("请选择 x-shell 会话备份文件。".into());
    }
    let mut bytes = Zeroizing::new(Vec::new());
    File::open(path)
        .map_err(error)?
        .take((MAX_FILE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    if bytes.len() > MAX_FILE_BYTES {
        return Err("会话备份超过 8 MB。".into());
    }
    if !(bytes.starts_with(MAGIC) || bytes.starts_with(MAGIC_MULTIPLE_GROUPS))
        || bytes.len() <= HEADER_LEN + aead::AES_256_GCM.tag_len()
    {
        return Err("无法识别此 x-shell 会话备份版本。".into());
    }
    let (header, payload) = bytes.split_at_mut(HEADER_LEN);
    let (key, nonce) = key_and_nonce(header, password)?;
    let plain = key
        .open_in_place(nonce, aead::Aad::from(&*header), payload)
        .map_err(|_| "导出密码不正确，或备份文件已损坏。".to_string())?;
    serde_json::from_slice(plain).map_err(|_| "备份中的会话格式无效。".into())
}
