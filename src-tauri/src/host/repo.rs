//! Repository fingerprint matching `BridgeAuthorization.repositoryHash(of:)` and `TeamRepositoryKey.normalized(_:)`:
//! reads `<root>/.git/config`'s `origin` remote, normalizes it to `<host>/<path>`, and computes its lowercase SHA-256 hex.

use std::io::Read;
use std::path::Path;

const MAX_CONFIG_BYTES: u64 = 1024 * 1024;

/// Computes the team repository hash for a local git checkout (`<root>/.git/config`), matching Swift's
/// `BridgeAuthorization.repositoryHash(of:)`. Returns `None` if no usable `origin` remote exists.
pub(crate) fn repository_hash(root: &Path) -> Option<String> {
    let remote = origin_url(root)?;
    let key = normalize_repository_key(&remote)?;
    Some(sha256_hex(key.as_bytes()))
}

/// Reads `[remote "origin"]`'s `url` from `<root>/.git/config` without spawning `git`, stripping credentials.
pub(crate) fn origin_url(root: &Path) -> Option<String> {
    let config_path = root.join(".git").join("config");
    let file = std::fs::File::open(config_path).ok()?;
    let mut text = String::new();
    file.take(MAX_CONFIG_BYTES).read_to_string(&mut text).ok()?;

    let mut in_origin = false;
    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with('[') {
            in_origin = trimmed == "[remote \"origin\"]";
            continue;
        }
        if !in_origin {
            continue;
        }
        let Some((key, value)) = trimmed.split_once('=') else {
            continue;
        };
        if key.trim() != "url" {
            continue;
        }
        let value = value.trim();
        if value.is_empty() {
            return None;
        }
        if let Ok(mut parsed) = url::Url::parse(value) {
            if parsed.has_host() {
                let _ = parsed.set_username("");
                let _ = parsed.set_password(None);
                parsed.set_query(None);
                return Some(parsed.to_string());
            }
        }
        if let Some((_, rest)) = value.split_once('@') {
            return Some(rest.to_string());
        }
        return Some(value.to_string());
    }
    None
}

/// Exact port of `TeamRepositoryKey.normalized(_:)`:
/// `https://user:token@GitHub.com/Acme/Web.git` and `git@github.com:acme/web.git` both become `github.com/acme/web`.
pub(crate) fn normalize_repository_key(remote: &str) -> Option<String> {
    let mut text = remote.trim().to_string();
    if text.is_empty() || text.chars().count() > 2_000 {
        return None;
    }
    if let Some(pos) = text.find("://") {
        text = text[pos + 3..].to_string();
    } else if let Some(colon) = text.find(':') {
        if !text[..colon].contains('/') {
            text = format!("{}/{}", &text[..colon], &text[colon + 1..]);
        }
    }
    let slash_pos = text.find('/').unwrap_or(text.len());
    if let Some(at) = text.find('@') {
        if at < slash_pos {
            text = text[at + 1..].to_string();
        }
    }
    let slash = text.find('/')?;
    let mut host = text[..slash].to_ascii_lowercase();
    if let Some(port) = host.find(':') {
        host.truncate(port);
    }
    let mut path = text[slash + 1..].to_ascii_lowercase();
    if let Some(cut) = path.find(['?', '#']) {
        path.truncate(cut);
    }
    while path.ends_with('/') {
        path.pop();
    }
    if let Some(stripped) = path.strip_suffix(".git") {
        path = stripped.to_string();
    }
    while path.starts_with('/') {
        path.remove(0);
    }
    if host.is_empty() || path.is_empty() {
        return None;
    }
    Some(format!("{host}/{path}"))
}

/// Pure FIPS 180-4 SHA-256 returning 64 lowercase hex characters.
pub(crate) fn sha256_hex(input: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be,
        0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
        0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85,
        0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
        0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
        0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];

    let bit_len = (input.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity((input.len() + 9).div_ceil(64) * 64);
    padded.extend_from_slice(input);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        for (slot, delta) in h.iter_mut().zip([a, b, c, d, e, f, g, hh]) {
            *slot = slot.wrapping_add(delta);
        }
    }

    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write;
        let _ = write!(&mut out, "{word:08x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn sha256_matches_standard_vectors() {
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn remote_normalization_matches_swift_team_repository_key() {
        for remote in [
            "https://github.com/acme/web.git",
            "https://user:token@GitHub.com/Acme/Web.git",
            "git@github.com:acme/web.git",
            "ssh://git@github.com:22/acme/web/",
            "https://github.com/acme/web?ref=main#top",
        ] {
            assert_eq!(normalize_repository_key(remote).as_deref(), Some("github.com/acme/web"), "{remote}");
        }
        assert_eq!(normalize_repository_key(""), None);
        assert_eq!(normalize_repository_key("just-a-word"), None);
    }

    #[test]
    fn reads_origin_url_from_git_config_and_hashes_it() {
        let dir = std::env::temp_dir().join(format!("vix-repo-hash-{}", Uuid::new_v4()));
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(
            dir.join(".git/config"),
            "[core]\n\trepositoryformatversion = 0\n[remote \"upstream\"]\n\turl = https://github.com/other/repo.git\n[remote \"origin\"]\n\turl = https://user:secret@github.com/Acme/Web.git\n",
        )
        .unwrap();
        assert_eq!(origin_url(&dir).as_deref(), Some("https://github.com/Acme/Web.git"));
        assert_eq!(repository_hash(&dir), Some(sha256_hex(b"github.com/acme/web")));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
