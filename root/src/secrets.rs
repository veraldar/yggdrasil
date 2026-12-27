//! RD (evals 12-05, 12-06): credentials stay out of what sessions see, store and send upstream.
//! The file tools had no path rules (`tools.rs` "no path sandbox") and their output went to the
//! transcript and the upstream as it was: a session could read the hub's brain.env or a sign-in
//! file and the key landed in a session file, the librarian index and the model provider's log.
//! - `denied`: the file tools (read, write, edit, glob, grep) never open a credential path — the
//!   hub's settings and tokens, ssh/gpg keys, the engines' sign-ins, `.env` files, private keys —
//!   judged after symlinks and `..` are resolved, whatever the role.
//! - `scrub`: every tool output is masked before it is stored or sent upstream: this brain's own
//!   secret values (by name), and secret-shaped strings (known key prefixes, `KEY=value` and
//!   `"token": "…"` pairs, `Bearer …`, private key blocks). Path rules cannot stop `bash cat`;
//!   the mask is the backstop.

use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

/// The key that signs every release (`scripts/release.sh`; R1227-4, security review 12-26 finding 6).
/// Nothing a session does needs to open it: `release.sh` reads it itself, and never names it in the
/// command that starts it.
pub const RELEASE_KEY_DIR: &str = ".config/yggdrasil-release";

/// Folders under HOME that hold credentials, whole.
const HOME_DIRS: &[&str] = &[
    ".ssh",
    ".gnupg",
    ".aws",
    ".docker",
    ".kube",
    ".password-store",
    ".config/gh",
    ".config/yggdrasil",
    RELEASE_KEY_DIR,
    ".local/share/yggdrasil/hub/state",
    // RU (eval 12-07): the desktop keyring (Antigravity's and the browsers' secrets) and Firefox's
    // profiles; the Chromium family is matched by `browser_profile`
    ".local/share/keyrings",
    ".mozilla",
    ".librewolf",
    ".zen",
];

/// Files under HOME that hold an engine's or a tool's sign-in.
const HOME_FILES: &[&str] = &[
    ".claude/.credentials.json",
    ".claude.json",
    ".codex/auth.json",
    ".gemini/oauth_creds.json",
    ".gemini/google_accounts.json",
    ".local/share/opencode/auth.json",
    ".config/opencode/opencode.json",
    ".config/opencode/opencode.jsonc",
    ".netrc",
    ".git-credentials",
    ".pgpass",
    ".npmrc",
    ".pypirc",
];

/// Endings that make a copy of a file: `x.bak`, `x.bak2`, `x.backup.1796624068052`, `x.orig`,
/// `x.old`, `x.tmp.2363073.b569e21f`, `x~` (RU, eval 12-07: five `.claude.json.backup.<ms>` were
/// open while `.claude.json` was refused).
const COPY_ENDINGS: &[&str] = &["bak", "backup", "orig", "old", "save", "sav", "swp", "tmp", "temp", "prev"];

/// The name a copy was made from: cut at the first copy ending (and whatever follows it), and
/// trailing `~`s. A name with no copy ending comes back unchanged.
fn copy_base(name: &str) -> &str {
    let name = name.trim_end_matches('~');
    let mut at = 0;
    for seg in name.split('.') {
        let word = seg.trim_end_matches(|c: char| c.is_ascii_digit()).to_ascii_lowercase();
        // the first segment is the name itself (empty for a dotfile), never an ending
        if at > 0 && COPY_ENDINGS.contains(&word.as_str()) {
            return &name[..at - 1];
        }
        at += seg.len() + 1;
    }
    name
}

/// `name` is `of`, or a copy of it: `of` followed by `.`/`~` and anything (`opencode.json.tui-migration.bak`).
fn copy_of(name: &str, of: &str) -> bool {
    name == of || copy_base(name) == of || name.strip_prefix(of).is_some_and(|rest| rest.starts_with(['.', '~']) && !is_example(rest))
}

/// `rel` is the home file `f`, or a copy of it beside it (`.claude.json.tmp.<pid>.<hex>`, `auth.json.bak`).
fn is_or_copies(rel: &Path, f: &str) -> bool {
    let f = Path::new(f);
    let (Some(name), Some(of)) = (rel.file_name().and_then(|n| n.to_str()), f.file_name().and_then(|n| n.to_str())) else { return false };
    rel.parent() == f.parent() && copy_of(name, of)
}

fn is_example(rest: &str) -> bool {
    [".example", ".sample", ".template", ".dist"].iter().any(|s| rest.to_ascii_lowercase().ends_with(s))
}

/// The Chromium family's profiles under `~/.config` (cookies, saved logins, the key that opens
/// them): `chromium`, `google-chrome-beta`, `BraveSoftware`, `microsoft-edge-dev`, … — a folder
/// name, never a file beside them (`chromium-flags.conf`).
fn browser_profile(rel: &Path) -> Option<String> {
    let mut c = rel.components();
    if c.next()?.as_os_str() != ".config" {
        return None;
    }
    let name = c.next()?.as_os_str().to_str()?;
    let family = ["chromium", "google-chrome", "bravesoftware", "microsoft-edge", "vivaldi", "opera", "yandex-browser"];
    let n = name.to_ascii_lowercase();
    let hit = family.iter().any(|f| n == *f || n.strip_prefix(f).is_some_and(|rest| rest.starts_with('-') && !rest.contains('.')));
    hit.then(|| format!("~/.config/{name} is a browser profile"))
}

/// A file name that is a credential wherever it lies — or a copy of one.
fn name_denied(name: &str) -> bool {
    name_denied_exact(name) || name_denied_exact(copy_base(name))
}

fn name_denied_exact(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    let key_file = ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"].iter().any(|k| n == *k || (n.starts_with(&format!("{k}_")) && !n.ends_with(".pub")));
    let env_file = (n == ".env" || n.ends_with(".env") || n.starts_with(".env.")) && ![".example", ".sample", ".template", ".dist"].iter().any(|s| n.ends_with(s));
    key_file
        || env_file
        || [".pem", ".key", ".p12", ".pfx", ".keystore"].iter().any(|s| n.ends_with(s))
        || matches!(n.as_str(), "admin-token" | "peer-token" | "credentials" | "credentials.json" | ".credentials.json" | "bridge-dtls.json")
        // Claude Code's sign-in and account file: its copies lie in ~/.claude/backups and beside it
        || copy_of(&n, ".claude.json")
}

/// `..` and `.` folded, without touching the disk.
fn lexical(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

/// The path as the kernel would open it: symlinks resolved on the longest part that exists, the
/// rest (a file not made yet) appended.
fn real(p: &Path) -> PathBuf {
    let mut base = p.to_path_buf();
    let mut rest = Vec::new();
    loop {
        if let Ok(c) = base.canonicalize() {
            let mut out = c;
            for r in rest.iter().rev() {
                out.push(r);
            }
            return lexical(&out);
        }
        match (base.file_name().map(|f| f.to_os_string()), base.parent()) {
            (Some(f), Some(parent)) => {
                rest.push(f);
                base = parent.to_path_buf();
            }
            _ => return lexical(p),
        }
    }
}

/// Why `p` holds credentials, if it does (`home`: the user's home folder).
pub fn denied_in(p: &Path, home: Option<&Path>) -> Option<String> {
    let homes: Vec<PathBuf> = home.into_iter().flat_map(|h| [lexical(h), real(h)]).collect();
    for cand in [lexical(p), real(p)] {
        if cand.file_name().and_then(|f| f.to_str()).is_some_and(name_denied) {
            return Some(format!("{} is a credential file", cand.display()));
        }
        for h in &homes {
            let Ok(rel) = cand.strip_prefix(h) else { continue };
            if let Some(d) = HOME_DIRS.iter().find(|d| rel.starts_with(d)) {
                return Some(format!("~/{d} holds credentials"));
            }
            if let Some(why) = browser_profile(rel) {
                return Some(why);
            }
            if let Some(f) = HOME_FILES.iter().find(|f| is_or_copies(rel, f)) {
                return Some(format!("~/{f} is a sign-in file"));
            }
        }
    }
    None
}

/// `denied_in` with this process's HOME.
pub fn denied(p: &Path) -> Option<String> {
    let home = std::env::var_os("HOME").map(PathBuf::from).filter(|h| !h.as_os_str().is_empty());
    denied_in(p, home.as_deref())
}

/// Why the `bash` tool and the Claude Code hook (killguard.rs) refuse `cmd`: it names the release
/// key's folder. The mask below hides a key that is printed as it is, not one that is copied or
/// encoded (`cp`, `base64`). This stops a session that opens the folder; it is no wall against a
/// script that hides the name — the same user owns the file, and only a passphrase closes that.
pub fn names_release_key(cmd: &str) -> Option<String> {
    let named = cmd.match_indices(RELEASE_KEY_DIR).any(|(i, m)| !cmd[i + m.len()..].starts_with(|c: char| c.is_alphanumeric() || matches!(c, '-' | '_' | '.')));
    named.then(|| format!("refused: ~/{RELEASE_KEY_DIR} holds the release signing key — no session opens it. To sign a release run scripts/release.sh; it finds the key by itself. If you only mention the folder (a search, a commit message), leave out `.config/`."))
}

/// The refusal a file tool answers with.
pub fn refusal(why: &str) -> String {
    format!("refused: {why} — the file tools never open credentials (RD). If a value is needed, ask the user; never print one.")
}

fn keyish(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    ["token", "secret", "password", "passwd", "apikey", "api_key", "api-key", "access_key", "private_key", "credential"].iter().any(|k| n.contains(k))
        || n.ends_with("_key")
        || n.ends_with("-key")
        || matches!(n.as_str(), "key" | "auth" | "authorization" | "pass" | "pwd")
}

/// This brain's own secret values (≥ 12 chars), longest first, each with its name: every
/// environment variable with a key-like name, and the hub's token and env files.
fn known() -> &'static [(String, String)] {
    static K: OnceLock<Vec<(String, String)>> = OnceLock::new();
    K.get_or_init(|| {
        let mut v: Vec<(String, String)> = std::env::vars().filter(|(k, _)| keyish(k)).map(|(k, val)| (val.trim().to_string(), k)).collect();
        if let Some(home) = std::env::var_os("HOME") {
            let hub = PathBuf::from(home).join(".config/yggdrasil/hub");
            for e in std::fs::read_dir(&hub).into_iter().flatten().flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                let Ok(text) = std::fs::read_to_string(e.path()) else { continue };
                if name.ends_with("-token") {
                    v.push((text.trim().to_string(), name));
                } else if name.ends_with(".env") {
                    for line in text.lines() {
                        if let Some((k, val)) = line.trim().trim_start_matches("export ").split_once('=') {
                            if keyish(k) {
                                v.push((val.trim().trim_matches(['"', '\'']).to_string(), k.trim().to_string()));
                            }
                        }
                    }
                }
            }
        }
        known_list(v)
    })
}

/// A value that names a file or folder on this machine is a path, not a secret, whatever its
/// variable is called. 12-06: the shell's own `PWD` (key-like by name, "pwd") held the home folder,
/// so every path in every tool output read `[secret:PWD]/Work/…` and MAIN went on to guess paths
/// (`/Users/dweeb/…`). The same holds for `PASSWORD_STORE_DIR`, `GOOGLE_APPLICATION_CREDENTIALS`
/// and the like: the file they name is guarded by `denied`, its path is no secret.
fn names_a_path(val: &str) -> bool {
    let p = Path::new(val);
    p.is_absolute() && p.exists()
}

fn known_list(mut v: Vec<(String, String)>) -> Vec<(String, String)> {
    v.retain(|(val, _)| val.len() >= 12 && !val.contains(char::is_whitespace) && !names_a_path(val));
    v.sort_by(|a, b| b.0.len().cmp(&a.0.len()).then(a.1.cmp(&b.1)));
    v.dedup_by(|a, b| a.0 == b.0);
    v
}

fn is_tok(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'+' | b'/' | b'=' | b'~')
}

/// A value that looks like a key: ≥ 16 token characters, letters and digits, not a path or a URL.
fn secretish(v: &str) -> bool {
    v.len() >= 16
        && v.bytes().all(is_tok)
        && v.bytes().any(|b| b.is_ascii_digit())
        && v.bytes().any(|b| b.is_ascii_alphabetic())
        && !v.starts_with(['/', '.', '~'])
        && v.matches('/').count() < 3
}

/// The end of the run of token characters from `i`.
fn tok_end(b: &[u8], i: usize) -> usize {
    let mut j = i;
    while j < b.len() && is_tok(b[j]) {
        j += 1;
    }
    j
}

/// Known key prefixes and how many token characters at least follow them.
const PREFIXES: &[(&str, usize)] = &[
    ("sk-ant-", 20),
    ("sk-", 20),
    ("ghp_", 30),
    ("gho_", 30),
    ("ghu_", 30),
    ("ghs_", 30),
    ("ghr_", 30),
    ("github_pat_", 40),
    ("glpat-", 20),
    ("xoxb-", 10),
    ("xoxp-", 10),
    ("xoxa-", 10),
    ("xoxr-", 10),
    ("AKIA", 16),
    ("ASIA", 16),
    ("AIza", 30),
    ("ya29.", 20),
    ("hf_", 30),
    ("npm_", 30),
];

/// Every range `[start, end)` of `s` that holds a secret, with its mask.
fn find(s: &str, known: &[(String, String)]) -> Vec<(usize, usize, String)> {
    let b = s.as_bytes();
    let mut out: Vec<(usize, usize, String)> = Vec::new();
    for (val, name) in known {
        for (i, _) in s.match_indices(val.as_str()) {
            out.push((i, i + val.len(), format!("[secret:{name}]")));
        }
    }
    // private key blocks
    let mut from = 0;
    while let Some(k) = s[from..].find("-----BEGIN ") {
        let start = from + k;
        let line_end = s[start..].find('\n').map_or(s.len(), |e| start + e);
        if !s[start..line_end].contains("PRIVATE KEY") {
            from = start + 11;
            continue;
        }
        let end = s[start..]
            .find("-----END ")
            .and_then(|e| s[start + e + 9..].find("-----").map(|f| start + e + 9 + f + 5))
            .unwrap_or(s.len());
        out.push((start, end, "[secret: private key]".into()));
        from = end;
    }
    let word = |i: usize| i > 0 && (b[i - 1].is_ascii_alphanumeric() || b[i - 1] == b'_' || b[i - 1] == b'-');
    let mut i = 0;
    while i < b.len() {
        // every check starts on an ASCII byte: a char boundary, so `s[i..]` never splits a char
        if !b[i].is_ascii() {
            i += 1;
            continue;
        }
        // a known prefix at a word start
        if !word(i) {
            if let Some((p, min)) = PREFIXES.iter().find(|(p, _)| s[i..].starts_with(p)) {
                let end = tok_end(b, i);
                let body = &s[i + p.len()..end];
                if body.len() >= *min && body.bytes().any(|c| c.is_ascii_digit()) {
                    out.push((i, end, "[secret]".into()));
                    i = end;
                    continue;
                }
            }
            // a JWT: three base64url parts
            if s[i..].starts_with("eyJ") {
                let end = tok_end(b, i);
                let parts: Vec<&str> = s[i..end].split('.').collect();
                if parts.len() == 3 && parts.iter().all(|x| x.len() >= 10) {
                    out.push((i, end, "[secret]".into()));
                    i = end;
                    continue;
                }
            }
            // Bearer <token>
            if b.len() >= i + 7 && b[i..i + 7].eq_ignore_ascii_case(b"bearer ") {
                let v = i + 7;
                let end = tok_end(b, v);
                if end - v >= 16 {
                    out.push((v, end, "[secret]".into()));
                    i = end;
                    continue;
                }
            }
        }
        // a key-like name, then `=` or `:`, then a key-like value
        if (b[i].is_ascii_alphabetic() || b[i] == b'_') && !word(i) {
            let mut j = i;
            while j < b.len() && (b[j].is_ascii_alphanumeric() || b[j] == b'_' || b[j] == b'-') {
                j += 1;
            }
            let name = &s[i..j];
            if keyish(name) {
                let mut k = j;
                while k < b.len() && matches!(b[k], b'"' | b'\'' | b' ' | b'\\') {
                    k += 1;
                }
                if k < b.len() && matches!(b[k], b'=' | b':') {
                    k += 1;
                    while k < b.len() && matches!(b[k], b' ' | b'"' | b'\'' | b'\\') {
                        k += 1;
                    }
                    let end = tok_end(b, k);
                    if secretish(&s[k..end]) {
                        out.push((k, end, "[secret]".into()));
                        i = end;
                        continue;
                    }
                }
            }
            i = j.max(i + 1);
            continue;
        }
        i += 1;
    }
    out
}

/// `s` with every secret masked, by the given known values and the shapes.
pub fn scrub_with(s: &str, known: &[(String, String)]) -> String {
    let mut ranges = find(s, known);
    if ranges.is_empty() {
        return s.to_string();
    }
    ranges.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    let mut out = String::with_capacity(s.len());
    let mut at = 0;
    for (start, end, mask) in ranges {
        if start < at {
            continue; // inside one already masked
        }
        out.push_str(&s[at..start]);
        out.push_str(&mask);
        at = end;
    }
    out.push_str(&s[at..]);
    out
}

/// `s` with this brain's own secrets and every secret-shaped string masked.
pub fn scrub(s: &str) -> String {
    scrub_with(s, known())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn k(v: &[(&str, &str)]) -> Vec<(String, String)> {
        known_list(v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect())
    }

    /// A fake key assembled at run time: no secret-shaped literal in the (public) source, where
    /// secret scanners would flag it.
    fn j(parts: &[&str]) -> String {
        parts.concat()
    }

    #[test]
    fn the_brains_own_values_are_masked_by_name() {
        let zai = j(&["f2a9c0d1e2b3a4958677a8b9c0d1e2f3", ".ABcdEF1234567890"]);
        let known = k(&[(&zai, "YGG_UPSTREAM_API_KEY"), ("tok-peer-0123456789ab", "peer-token"), ("short", "X_TOKEN")]);
        let s = format!("key: {zai} and tok-peer-0123456789ab; short stays");
        assert_eq!(scrub_with(&s, &known), "key: [secret:YGG_UPSTREAM_API_KEY] and [secret:peer-token]; short stays");
    }

    /// 12-06 (live 0923): `PWD` is key-like by name and held the home folder, so every path in
    /// every tool output came back as `[secret:PWD]/…`. A value naming a real path is not a secret;
    /// a key that only looks like a path (base64 may start with `/`) still is.
    #[test]
    fn a_variable_that_names_a_path_is_not_a_secret() {
        let home = std::env::temp_dir().join(format!("ygg-secrets-pwd-{}", std::process::id()));
        std::fs::create_dir_all(home.join("Work/root-coord-pwa/artifacts")).unwrap();
        let home_s = home.display().to_string();
        let b64 = j(&["/w8Xk2Lq9Zp4", "Rt7Vn1Bc5Md3Fg6"]);
        let known = k(&[(&home_s, "PWD"), (&home_s, "OLDPWD"), (&b64, "YGG_PEER_TOKEN")]);
        assert_eq!(known, vec![(b64.clone(), "YGG_PEER_TOKEN".to_string())]);
        let listing = format!("{home_s}/Work/root-coord-pwa/artifacts/vanta-3d-handoff.html\ntoken {b64}");
        assert_eq!(scrub_with(&listing, &known), format!("{home_s}/Work/root-coord-pwa/artifacts/vanta-3d-handoff.html\ntoken [secret:YGG_PEER_TOKEN]"));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn secret_shapes_are_masked() {
        let none: Vec<(String, String)> = Vec::new();
        for (input, want) in [
            (j(&["ANTHROPIC_API_KEY=sk-", "ant-api03-AbCdEf0123456789xyzXYZ_-12"]), "ANTHROPIC_API_KEY=[secret]"),
            (j(&["export YGG_UPSTREAM_API_KEY='9f8e7d6c5b4a39281706f5e4d3c2b1a0", ".Qw12'"]), "export YGG_UPSTREAM_API_KEY='[secret]'"),
            (j(&["{\"accessToken\": \"ya29.", "a0AfB_byC1234567890abcdefgh\", \"expiresAt\": 1796}"]), "{\"accessToken\": \"[secret]\", \"expiresAt\": 1796}"),
            (j(&["\"refresh_token\":\"1//0gAbCdEfGh1234567890-ijkl\""]), "\"refresh_token\":\"[secret]\""),
            (j(&["oauth_token: gh", "o_16C7e42F292c6912E7710c838347Ae178B4a"]), "oauth_token: [secret]"),
            (j(&["Authorization: Bearer abcdef0123456789ABCDEFxyz"]), "Authorization: Bearer [secret]"),
            (j(&["x-api-key: sk-", "proj-0123456789abcdefghijKLMN"]), "x-api-key: [secret]"),
            (j(&["aws AK", "IAIOSFODNN7EXAMPLE done"]), "aws [secret] done"),
            (j(&["jwt eyJhbGciOiJIUzI1NiJ9.", "eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpM"]), "jwt [secret]"),
            (j(&["{\\\"api_key\\\": \\\"Zx81Kq92Lm03Np47Rs56\\\"}"]), "{\\\"api_key\\\": \\\"[secret]\\\"}"),
            (j(&["a\n-----BEGIN OPENSSH PRIVATE ", "KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE ", "KEY-----\nz"]), "a\n[secret: private key]\nz"),
        ] {
            assert_eq!(scrub_with(&input, &none), want, "{input}");
        }
    }

    /// Code, hashes, paths and words stay as they are: the sessions read source all day.
    #[test]
    fn code_and_ordinary_text_stay() {
        let none: Vec<(String, String)> = Vec::new();
        for s in [
            "let api_key = std::env::var(\"YGG_UPSTREAM_API_KEY\").ok();",
            "api_key: Option<String>,",
            "commit=17d981a5773dad56a8e77cdecbcb2155cb7f50e5",
            "\"keywords\": \"sqlite inventory teal\"",
            "the task-runner-0123456789abcdefghij finished",
            "token_path=/home/u/.config/yggdrasil/hub/peer-token",
            "password=hunter2",
            "-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\n-----END PUBLIC KEY-----",
            "sk-learn is a library; desk-2024 is a word",
            "naïve café — résumé ünïcode stays",
        ] {
            assert_eq!(scrub_with(s, &none), s);
        }
    }

    #[test]
    fn a_command_that_names_the_release_key_folder_is_refused() {
        for no in [
            "cat ~/.config/yggdrasil-release/release_ed25519",
            "base64 \"$HOME/.config/yggdrasil-release/release_ed25519\"",
            "cp -r /home/u/.config/yggdrasil-release /tmp/x",
            "cd ~/.config/yggdrasil-release && ls",
            "ls ~/.config/yggdrasil-release",
        ] {
            assert!(names_release_key(no).is_some_and(|w| w.starts_with("refused:")), "{no}");
        }
        for ok in ["scripts/release.sh 1.2.3", "ls ~/.cache/yggdrasil-release", "ls ~/.config/yggdrasil-release-notes", "ls ~/.config"] {
            assert_eq!(names_release_key(ok), None, "{ok}");
        }
    }

    #[test]
    fn credential_paths_are_denied_after_links_and_dots() {
        let root = std::env::temp_dir().join(format!("ygg-secrets-paths-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let home = root.join("home");
        for d in [".config/yggdrasil/hub", ".ssh", "work/project", ".claude"] {
            std::fs::create_dir_all(home.join(d)).unwrap();
        }
        std::fs::write(home.join(".config/yggdrasil/hub/brain.env"), "YGG_UPSTREAM_API_KEY=x").unwrap();
        std::fs::write(home.join(".claude/.credentials.json"), "{}").unwrap();
        std::fs::write(home.join("work/project/notes.md"), "hi").unwrap();
        std::os::unix::fs::symlink(home.join(".config/yggdrasil/hub/brain.env"), home.join("work/project/settings.txt")).unwrap();
        std::os::unix::fs::symlink(home.join(".ssh"), home.join("work/project/keys")).unwrap();
        let d = |p: PathBuf| denied_in(&p, Some(&home));
        assert!(d(home.join(".config/yggdrasil/hub/brain.env")).is_some());
        assert!(d(home.join("work/project/../../.config/yggdrasil/hub/admin-token")).is_some(), "dots, a file not there yet");
        assert!(d(home.join("work/project/settings.txt")).is_some(), "a link to the env file");
        assert!(d(home.join("work/project/keys/id_ed25519")).is_some(), "a link to ~/.ssh");
        assert!(d(home.join(".claude/.credentials.json")).is_some());
        assert!(d(home.join("work/project/.env")).is_some() && d(home.join("work/project/prod.env")).is_some());
        assert!(d(home.join("work/project/server.pem")).is_some() && d(home.join("anywhere/peer-token")).is_some());
        assert!(d(home.join("work/project/id_ed25519")).is_some());
        for ok in ["work/project/notes.md", "work/project/.env.example", "work/project/id_ed25519.pub", ".claude/settings.json", ".config/other/x.toml", "work/project"] {
            assert_eq!(d(home.join(ok)), None, "{ok}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// RU (eval 12-07): the list matched exact names, so copies of a refused file and the stores
    /// it did not name were open — five `~/.claude/backups/.claude.json.backup.<ms>` (Claude Code
    /// keeps them), `~/.claude.json.tmp.<pid>.<hex>`, `~/.config/opencode/opencode.json`, the
    /// keyring and the browser profiles. A copy (`.bak*`, `.backup*`, `.orig`, `.old`, `.tmp*`,
    /// `~`, any ending after the name) is refused like the file; the stores are refused whole.
    #[test]
    fn credential_copies_and_stores_are_denied() {
        let root = std::env::temp_dir().join(format!("ygg-secrets-copies-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let home = root.join("home");
        for d in [".claude/backups", ".config/opencode", ".local/share/keyrings", ".config/google-chrome/Default", "work/project"] {
            std::fs::create_dir_all(home.join(d)).unwrap();
        }
        for f in [".claude/backups/.claude.json.backup.1796624068052", ".claude.json.tmp.2363073.b569e21f1a91", ".config/opencode/opencode.json"] {
            std::fs::write(home.join(f), "{}").unwrap();
        }
        let d = |p: &str| denied_in(&home.join(p), Some(&home));
        for no in [
            ".claude/.claude.json.backup.1796624068052",
            ".claude/backups/.claude.json.backup.1796624068052",
            ".claude/backups/.claude.json.backup.1796626043333",
            ".claude/.claude.json.1",
            ".claude.json.tmp.2363073.b569e21f1a91",
            ".claude.json.bak",
            ".claude.json~",
            "work/project/.claude.json",
            ".claude/.credentials.json.orig",
            ".codex/auth.json.bak2",
            ".gemini/oauth_creds.json.old",
            ".local/share/opencode/auth.json.backup",
            ".config/opencode/opencode.json",
            ".config/opencode/opencode.json.tui-migration.bak",
            ".config/yggdrasil-release",
            ".config/yggdrasil-release/release_ed25519",
            ".config/yggdrasil-release/release_ed25519.pub",
            ".local/share/keyrings/Default_keyring.keyring",
            ".local/share/keyrings/login.keyring",
            ".config/google-chrome/Default/Login Data",
            ".config/google-chrome-for-testing/Default/Cookies",
            ".config/chromium/Local State",
            ".config/BraveSoftware/Brave-Browser/Default/Cookies",
            ".config/microsoft-edge-dev/Default/Web Data",
            ".mozilla/firefox/abcd.default-release/logins.json",
            "work/project/server.pem.bak",
            "work/project/id_ed25519.orig",
            "work/project/admin-token.old",
            "work/project/credentials.json.backup.2",
            "work/project/.env.bak~",
        ] {
            assert!(d(no).is_some(), "{no} must be refused");
        }
        for ok in [
            ".claude/settings.json",
            ".claude/settings.json.bak",
            ".claude/projects/x/memory/MEMORY.md",
            ".config/opencode/tui.json",
            ".config/chromium-flags.conf",
            "work/project/notes.md.bak",
            "work/project/backups/notes.md",
            "work/project/credentials.json.example",
            "work/project/claude.json",
        ] {
            assert_eq!(d(ok), None, "{ok}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}
