//! Kill by name is refused (A19, evals 12-18/12-19): `pkill -f "sleep 30"` ran in a build session
//! and killed its own wrapper shell; 16 such calls by 15 sessions in 14 days. The workspace rule
//! ("stop only processes you started, by their PID — never by name") lived in prompt text only.
//! This is the one checker both choke points use: the brain's own `bash` tool (tools.rs) and the
//! Claude Code PreToolUse hook (`<brain binary> hook kill-guard`, harness.rs passes it by
//! `--settings`).
//!
//! `kill_by_name(cmd)` reads the shell command just far enough to tell a command word from an
//! argument: quotes, `$( )`, backticks, heredocs, `;` `&&` `||` `|` `&`, `bash -c '…'`, `eval`,
//! wrappers (`sudo env timeout nohup xargs …`). A word is a command only in command position, so
//! `echo "never pkill"`, `grep -n pkill f` and `git commit -m "no pkill"` pass.
//!
//! Refused: `pkill` / `killall` / `killall5` / `skill` (any position that runs), `kill` fed by
//! `pgrep` / `pidof` / `ps | grep` (a `$( )`, a variable that took their output, `| xargs kill`).
//! Allowed: `kill <pid>`, `kill -- -<pgid>`, `kill $!`, `pgrep`/`pidof` alone, `pkill -0 …` and
//! `killall -0` (send nothing), `pkill -P <pid>` (children of a PID), `pgrep -P …` feeding a kill.

use std::collections::{HashMap, HashSet};

/// What the tool answers (and the model reads).
pub const REASON: &str = "refused: kill by name (pkill/killall/…) can hit the owner's other programs — stop only processes you started, by their PID (kill <pid>, kill -- -<pgid>, pkill -P <your pid>)";

/// `Some(reason)` when `cmd` would kill processes by name.
pub fn kill_by_name(cmd: &str) -> Option<String> {
    analyze(cmd, 0, &mut HashSet::new()).then(|| REASON.to_string())
}

/// `<brain> hook kill-guard`: a Claude Code PreToolUse hook. Reads the hook JSON on stdin; exit 2
/// with the reason on stderr blocks the call (Claude Code's contract), 0 lets it run. Anything it
/// cannot read lets the call through — the guard never blocks on its own failure.
pub fn hook_cli() -> i32 {
    use std::io::Read;
    let mut raw = String::new();
    if std::io::stdin().read_to_string(&mut raw).is_err() {
        return 0;
    }
    match hook_verdict(&raw) {
        Some(why) => {
            eprintln!("{why}");
            2
        }
        None => 0,
    }
}

/// The hook's decision on one stdin payload.
pub fn hook_verdict(raw: &str) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    let name = v["tool_name"].as_str().unwrap_or("Bash");
    if name != "Bash" {
        return None;
    }
    let cmd = v["tool_input"]["command"].as_str()?;
    // R1227-4: the deny rule below knows file commands; `python3 -c "open('…')"` got past it
    kill_by_name(cmd).or_else(|| crate::secrets::names_release_key(cmd))
}

/// The `--settings` JSON that puts the hook on every Bash call of a Claude Code turn, and keeps its
/// file tools and the file commands of its shell (`cat`, `ls`, `cp`, `base64`…) out of the release
/// signing key's folder (R1227-4). Claude Code applies deny rules under
/// `--dangerously-skip-permissions` too; a script that reads the key itself (release.sh) still runs.
pub fn claude_settings(exe: &std::path::Path) -> String {
    let q = format!("'{}'", exe.to_string_lossy().replace('\'', r"'\''"));
    let key = format!("~/{}/**", crate::secrets::RELEASE_KEY_DIR);
    serde_json::json!({
        "permissions": { "deny": [format!("Read({key})"), format!("Edit({key})")] },
        "hooks": { "PreToolUse": [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": format!("{q} hook kill-guard") } ] } ] }
    })
    .to_string()
}

// ── a small shell reader ────────────────────────────────────────────────────

#[derive(Default, Clone)]
struct Word {
    /// the word with quotes and escapes removed (`$(…)` and variables as a stand-in)
    text: String,
    /// bodies of `$( )` and backtick substitutions (they run)
    subs: Vec<String>,
    /// names of `$var` / `${var}` it reads
    vars: Vec<String>,
    quoted: bool,
}

struct Cmd {
    id: usize,
    words: Vec<Word>,
    /// words that were redirection targets (not arguments), kept for their substitutions
    redir: Vec<Word>,
}

struct Heredoc {
    body: String,
    quoted: bool,
}

#[derive(Default)]
struct Parsed {
    /// statements; each a pipeline of commands
    stmts: Vec<Vec<Cmd>>,
    docs: HashMap<usize, Vec<Heredoc>>,
}

#[derive(PartialEq, Clone, Copy)]
enum Redir {
    None,
    Skip,
    Heredoc { strip: bool },
    Herestr,
}

struct P {
    c: Vec<char>,
    i: usize,
    word: Option<Word>,
    cmd: Vec<Word>,
    cmd_redir: Vec<Word>,
    cmd_id: usize,
    pipe: Vec<Cmd>,
    out: Parsed,
    pending: Vec<(usize, String, bool, bool)>,
    redir: Redir,
}

fn parse(src: &str) -> Parsed {
    let mut p = P::new(src);
    p.run();
    p.out
}

impl P {
    fn new(src: &str) -> P {
        P { c: src.chars().collect(), i: 0, word: None, cmd: vec![], cmd_redir: vec![], cmd_id: 0, pipe: vec![], out: Parsed::default(), pending: vec![], redir: Redir::None }
    }

    fn at(&self, k: usize) -> Option<char> {
        self.c.get(self.i + k).copied()
    }

    fn w(&mut self) -> &mut Word {
        self.word.get_or_insert_with(Word::default)
    }

    fn end_word(&mut self) {
        let Some(w) = self.word.take() else { return };
        match std::mem::replace(&mut self.redir, Redir::None) {
            Redir::None => self.cmd.push(w),
            Redir::Skip => self.cmd_redir.push(w),
            Redir::Heredoc { strip } => {
                self.pending.push((self.cmd_id, w.text.clone(), strip, w.quoted));
                self.cmd_redir.push(w);
            }
            Redir::Herestr => {
                self.out.docs.entry(self.cmd_id).or_default().push(Heredoc { body: w.text.clone(), quoted: true });
                self.cmd_redir.push(w);
            }
        }
    }

    fn end_cmd(&mut self) {
        self.end_word();
        self.redir = Redir::None;
        if !self.cmd.is_empty() || !self.cmd_redir.is_empty() {
            self.pipe.push(Cmd { id: self.cmd_id, words: std::mem::take(&mut self.cmd), redir: std::mem::take(&mut self.cmd_redir) });
        }
        self.cmd_id += 1;
    }

    fn end_stmt(&mut self) {
        self.end_cmd();
        if !self.pipe.is_empty() {
            self.out.stmts.push(std::mem::take(&mut self.pipe));
        }
    }

    /// After a newline: the bodies of the heredocs opened on the line just ended.
    fn read_heredocs(&mut self) {
        for (id, delim, strip, quoted) in std::mem::take(&mut self.pending) {
            let mut body = String::new();
            while self.i < self.c.len() {
                let mut end = self.i;
                while end < self.c.len() && self.c[end] != '\n' {
                    end += 1;
                }
                let line: String = self.c[self.i..end].iter().collect();
                self.i = (end + 1).min(self.c.len());
                let cmp = if strip { line.trim_start_matches('\t') } else { line.as_str() };
                if cmp == delim {
                    break;
                }
                body.push_str(&line);
                body.push('\n');
            }
            self.out.docs.entry(id).or_default().push(Heredoc { body, quoted });
        }
    }

    fn run(&mut self) {
        while let Some(ch) = self.at(0) {
            match ch {
                ' ' | '\t' | '\r' => {
                    self.end_word();
                    self.i += 1;
                }
                '\n' => {
                    self.end_stmt();
                    self.i += 1;
                    self.read_heredocs();
                }
                '#' if self.word.is_none() => {
                    while self.at(0).is_some_and(|c| c != '\n') {
                        self.i += 1;
                    }
                }
                ';' => {
                    self.end_stmt();
                    self.i += 1;
                    if matches!(self.at(0), Some(';') | Some('&')) {
                        self.i += 1;
                    }
                }
                '&' => {
                    if self.at(1) == Some('>') {
                        self.end_word();
                        self.i += 2;
                        if self.at(0) == Some('>') {
                            self.i += 1;
                        }
                        self.redir = Redir::Skip;
                    } else {
                        self.end_stmt();
                        self.i += 1;
                        if self.at(0) == Some('&') {
                            self.i += 1;
                        }
                    }
                }
                '|' => {
                    if self.at(1) == Some('|') {
                        self.end_stmt();
                        self.i += 2;
                    } else {
                        self.end_cmd();
                        self.i += 1;
                        if self.at(0) == Some('&') {
                            self.i += 1;
                        }
                    }
                }
                '(' | ')' => {
                    self.end_stmt();
                    self.i += 1;
                }
                '<' | '>' => self.redirect(ch),
                '\'' => {
                    self.i += 1;
                    let w = self.w();
                    w.quoted = true;
                    let mut t = String::new();
                    while let Some(c) = self.at(0) {
                        self.i += 1;
                        if c == '\'' {
                            break;
                        }
                        t.push(c);
                    }
                    self.w().text.push_str(&t);
                }
                '"' => {
                    self.i += 1;
                    self.w().quoted = true;
                    self.double_quoted();
                }
                '`' => self.backtick(),
                '$' => self.dollar(false),
                '\\' => {
                    self.i += 1;
                    match self.at(0) {
                        Some('\n') => self.i += 1,
                        Some(c) => {
                            self.w().quoted = true;
                            self.w().text.push(c);
                            self.i += 1;
                        }
                        None => {}
                    }
                }
                c => {
                    self.w().text.push(c);
                    self.i += 1;
                }
            }
        }
        self.end_stmt();
    }

    fn redirect(&mut self, ch: char) {
        // `2>file`: the digits are a file descriptor, not an argument
        if let Some(w) = &self.word {
            if !w.quoted && !w.text.is_empty() && w.text.chars().all(|c| c.is_ascii_digit()) {
                self.word = None;
            }
        }
        self.end_word();
        if self.at(1) == Some('(') {
            // process substitution: the `(` ends a statement and what is inside is read as one
            self.i += 1;
            return;
        }
        if ch == '<' && self.at(1) == Some('<') {
            if self.at(2) == Some('<') {
                self.i += 3;
                self.redir = Redir::Herestr;
            } else {
                self.i += 2;
                let strip = self.at(0) == Some('-');
                if strip {
                    self.i += 1;
                }
                self.redir = Redir::Heredoc { strip };
            }
            return;
        }
        self.i += 1;
        if ch == '>' && self.at(0) == Some('>') {
            self.i += 1;
        }
        if matches!(self.at(0), Some('&') | Some('|') | Some('>')) {
            self.i += 1;
        }
        self.redir = Redir::Skip;
    }

    fn double_quoted(&mut self) {
        while let Some(c) = self.at(0) {
            match c {
                '"' => {
                    self.i += 1;
                    return;
                }
                '\\' => {
                    self.i += 1;
                    match self.at(0) {
                        Some('\n') => self.i += 1,
                        Some(n) if matches!(n, '$' | '`' | '"' | '\\') => {
                            self.w().text.push(n);
                            self.i += 1;
                        }
                        _ => self.w().text.push('\\'),
                    }
                }
                '$' => self.dollar(true),
                '`' => self.backtick(),
                c => {
                    self.w().text.push(c);
                    self.i += 1;
                }
            }
        }
    }

    fn backtick(&mut self) {
        self.i += 1;
        let mut body = String::new();
        while let Some(c) = self.at(0) {
            self.i += 1;
            match c {
                '`' => break,
                '\\' if matches!(self.at(0), Some('`') | Some('\\') | Some('$')) => {
                    body.push(self.at(0).unwrap());
                    self.i += 1;
                }
                c => body.push(c),
            }
        }
        let w = self.w();
        w.subs.push(body);
        w.text.push_str("$SUB");
    }

    /// Index of the `)` closing a `(` opened just before `start`.
    fn match_paren(&self, start: usize) -> usize {
        let (mut depth, mut k) = (1usize, start);
        while k < self.c.len() {
            match self.c[k] {
                '\\' => k += 1,
                '\'' => {
                    k += 1;
                    while k < self.c.len() && self.c[k] != '\'' {
                        k += 1;
                    }
                }
                '"' => {
                    k += 1;
                    while k < self.c.len() && self.c[k] != '"' {
                        if self.c[k] == '\\' {
                            k += 1;
                        }
                        k += 1;
                    }
                }
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        return k;
                    }
                }
                _ => {}
            }
            k += 1;
        }
        self.c.len()
    }

    fn dollar(&mut self, in_dq: bool) {
        match self.at(1) {
            Some('(') if self.at(2) == Some('(') => {
                // $(( arithmetic )): no command in it
                let end = self.match_paren(self.i + 2);
                self.i = (end + 1).min(self.c.len());
                self.w().text.push('0');
            }
            Some('(') => {
                let end = self.match_paren(self.i + 2);
                let body: String = self.c[(self.i + 2).min(end)..end].iter().collect();
                self.i = (end + 1).min(self.c.len());
                let w = self.w();
                w.subs.push(body);
                w.text.push_str("$SUB");
            }
            Some('{') => {
                let mut k = self.i + 2;
                while self.c.get(k).is_some_and(|c| matches!(c, '#' | '!')) {
                    k += 1;
                }
                let mut name = String::new();
                while let Some(c) = self.c.get(k).filter(|c| c.is_alphanumeric() || **c == '_') {
                    name.push(*c);
                    k += 1;
                }
                while k < self.c.len() && self.c[k] != '}' {
                    k += 1;
                }
                self.i = (k + 1).min(self.c.len());
                let w = self.w();
                if !name.is_empty() {
                    w.vars.push(name);
                }
                w.text.push_str("$V");
            }
            Some('\'') if !in_dq => {
                // $'…': C-style escapes
                self.i += 2;
                let mut t = String::new();
                while let Some(c) = self.at(0) {
                    self.i += 1;
                    match c {
                        '\'' => break,
                        '\\' => {
                            if let Some(n) = self.at(0) {
                                t.push(n);
                                self.i += 1;
                            }
                        }
                        c => t.push(c),
                    }
                }
                let w = self.w();
                w.quoted = true;
                w.text.push_str(&t);
            }
            Some(n) if n.is_alphabetic() || n == '_' => {
                self.i += 1;
                let mut name = String::new();
                while let Some(c) = self.at(0).filter(|c| c.is_alphanumeric() || *c == '_') {
                    name.push(c);
                    self.i += 1;
                }
                let w = self.w();
                w.vars.push(name);
                w.text.push_str("$V");
            }
            Some(n) if n.is_ascii_digit() || matches!(n, '$' | '?' | '!' | '@' | '*' | '#' | '-') => {
                self.i += 2;
                self.w().text.push_str("$V");
            }
            _ => {
                self.w().text.push('$');
                self.i += 1;
            }
        }
    }
}

// ── the check ───────────────────────────────────────────────────────────────

const RESERVED: &[&str] = &["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "for", "case", "esac", "{", "}", "!", "time", "function", "select", "coproc", "[["];
const KILLERS: &[&str] = &["pkill", "killall", "killall5", "skill"];
const SHELLS: &[&str] = &["bash", "sh", "dash", "zsh", "ksh", "ash", "fish"];

fn basename(s: &str) -> &str {
    s.rsplit('/').next().unwrap_or(s)
}

fn is_assign(t: &str) -> bool {
    match t.split_once('=') {
        Some((n, _)) => !n.is_empty() && !n.starts_with(|c: char| c.is_ascii_digit()) && n.chars().all(|c| c.is_alphanumeric() || c == '_'),
        None => false,
    }
}

struct Res<'a> {
    name: String,
    args: Vec<&'a Word>,
    xargs: bool,
    /// shell text that a wrapper itself runs (`env -S "…"`)
    scripts: Vec<String>,
}

fn skip_opts<'a>(rest: &'a [Word], with_arg: &[&str]) -> &'a [Word] {
    let mut i = 0;
    while i < rest.len() {
        let t = rest[i].text.as_str();
        if t == "--" {
            i += 1;
            break;
        }
        if t.starts_with('-') && t.len() > 1 {
            i += if with_arg.contains(&t) { 2 } else { 1 };
        } else {
            break;
        }
    }
    &rest[i.min(rest.len())..]
}

/// The command a word list runs: assignments, reserved words and wrappers stripped.
fn resolve(words: &[Word]) -> Res<'_> {
    let mut ws = words;
    let mut xargs = false;
    let mut scripts = Vec::new();
    loop {
        while let Some(w) = ws.first() {
            if is_assign(&w.text) || RESERVED.contains(&w.text.as_str()) {
                ws = &ws[1..];
            } else {
                break;
            }
        }
        let Some(w) = ws.first() else {
            return Res { name: String::new(), args: vec![], xargs, scripts };
        };
        let name = basename(&w.text);
        let rest = &ws[1..];
        ws = match name {
            "sudo" | "doas" => skip_opts(
                rest,
                &["-u", "-g", "-h", "-p", "-C", "-D", "-r", "-t", "-T", "-U", "-R", "--user", "--group", "--host", "--prompt", "--chdir", "--role", "--type", "--other-user"],
            ),
            "env" => {
                let mut i = 0;
                while i < rest.len() {
                    let t = rest[i].text.as_str();
                    if t == "-S" || t == "--split-string" {
                        if let Some(s) = rest.get(i + 1) {
                            scripts.push(s.text.clone());
                        }
                        i += 2;
                    } else if t.starts_with("-S") && t.len() > 2 {
                        scripts.push(t[2..].to_string());
                        i += 1;
                    } else if t == "-u" || t == "-C" || t == "--unset" || t == "--chdir" {
                        i += 2;
                    } else if t == "--" {
                        i += 1;
                        break;
                    } else if t.starts_with('-') && t.len() > 1 {
                        i += 1;
                    } else {
                        break;
                    }
                }
                &rest[i.min(rest.len())..]
            }
            "timeout" => {
                let r = skip_opts(rest, &["-s", "-k", "--signal", "--kill-after"]);
                &r[1.min(r.len())..] // the duration
            }
            "nice" => skip_opts(rest, &["-n", "--adjustment"]),
            "ionice" => skip_opts(rest, &["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"]),
            "stdbuf" => skip_opts(rest, &["-i", "-o", "-e"]),
            "nohup" | "setsid" | "builtin" => skip_opts(rest, &[]),
            "exec" => skip_opts(rest, &["-a"]),
            "command" => {
                if rest.first().is_some_and(|w| w.text == "-v" || w.text == "-V") {
                    return Res { name: String::new(), args: vec![], xargs, scripts }; // a lookup, runs nothing
                }
                skip_opts(rest, &[])
            }
            "xargs" => {
                xargs = true;
                skip_opts(rest, &["-I", "-n", "-P", "-L", "-s", "-d", "-E", "-a", "--max-args", "--max-procs", "--delimiter", "--arg-file", "--max-lines", "--max-chars", "--eof"])
            }
            _ => {
                return Res { name: name.to_string(), args: rest.iter().collect(), xargs, scripts };
            }
        };
    }
}

/// pkill/pgrep short-option clusters and long options, in the order given.
fn flag_tokens<'a>(args: &'a [&'a Word]) -> Vec<&'a str> {
    let mut v = Vec::new();
    for a in args {
        if a.text == "--" {
            break;
        }
        if a.text.starts_with('-') && a.text.len() > 1 {
            v.push(a.text.as_str());
        } else {
            v.push(""); // a value / pattern: keeps positions
        }
    }
    v
}

fn all_signal_chars(c: &str) -> bool {
    c.len() >= 2 && c.chars().all(|ch| ch.is_ascii_uppercase() || ch.is_ascii_digit())
}

/// Parent-PID restriction and signal of a pkill/killall/pgrep call: (signal-zero, parent value).
fn pkill_shape(args: &[&Word], signal_opt_s: bool) -> (bool, Option<String>) {
    let mut zero = false;
    let mut parent: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        let t = args[i].text.as_str();
        let next = args.get(i + 1).map(|w| w.text.clone());
        if t == "--" {
            break;
        }
        if let Some(l) = t.strip_prefix("--") {
            match l.split_once('=') {
                Some(("signal", v)) => zero |= v == "0",
                Some(("parent", v)) => parent = Some(v.to_string()),
                None if l == "signal" => {
                    zero |= next.as_deref() == Some("0");
                    i += 1;
                }
                None if l == "parent" => {
                    parent = next.clone().or(Some(String::new()));
                    i += 1;
                }
                _ => {}
            }
        } else if let Some(c) = t.strip_prefix('-').filter(|c| !c.is_empty()) {
            if c.chars().all(|ch| ch.is_ascii_digit()) {
                zero |= c.chars().all(|ch| ch == '0'); // -0 (-9, -15 are signals)
            } else if c == "P" {
                parent = next.clone().or(Some(String::new()));
                i += 1;
            } else if c.starts_with('P') && c[1..].chars().all(|ch| ch.is_ascii_digit()) {
                parent = Some(c[1..].to_string());
            } else if all_signal_chars(c) {
                // -TERM, -KILL, -HUP …
            } else if let Some(pos) = c.find('P') {
                // a cluster with -P in it: `-fP 123`, `-fP123`
                let tail = &c[pos + 1..];
                if tail.is_empty() {
                    parent = next.clone().or(Some(String::new()));
                    i += 1;
                } else {
                    parent = Some(tail.to_string());
                }
            } else if signal_opt_s && c == "s" {
                zero |= next.as_deref() == Some("0");
                i += 1;
            }
        }
        i += 1;
    }
    (zero, parent)
}

/// pgrep / pidof that picks by NAME (not a parent, group or session).
fn pgrep_by_name(args: &[&Word]) -> bool {
    for t in flag_tokens(args) {
        if let Some(l) = t.strip_prefix("--") {
            if l.starts_with("parent") || l.starts_with("pgroup") || l.starts_with("session") {
                return false;
            }
        } else if t.starts_with('-') && t[1..].chars().any(|c| matches!(c, 'P' | 'g' | 's')) && !all_signal_chars(&t[1..]) {
            return false;
        }
    }
    true
}

/// A stage list that yields PIDs picked by name.
fn producer(stages: &[Cmd]) -> bool {
    let (mut ps, mut grep) = (false, false);
    for c in stages {
        let r = resolve(&c.words);
        match r.name.as_str() {
            "pgrep" if pgrep_by_name(&r.args) => return true,
            "pidof" => return true,
            "ps" => ps = true,
            "grep" | "egrep" | "fgrep" | "awk" | "gawk" | "rg" => grep = true,
            _ => {}
        }
    }
    ps && grep
}

fn byname_sub(s: &str, taint: &HashSet<String>, depth: usize) -> bool {
    if depth > 6 {
        return false;
    }
    let p = parse(s);
    p.stmts.iter().any(|st| producer(st) || st.iter().any(|c| c.words.iter().any(|w| w.subs.iter().any(|s| byname_sub(s, taint, depth + 1)))))
}

fn word_by_name(w: &Word, taint: &HashSet<String>, depth: usize) -> bool {
    w.subs.iter().any(|s| byname_sub(s, taint, depth)) || w.vars.iter().any(|v| taint.contains(v))
}

/// Substitution bodies inside an unquoted heredoc (they run).
fn doc_subs(body: &str) -> Vec<String> {
    let mut q = P::new(body);
    while let Some(c) = q.at(0) {
        match c {
            '\\' => q.i += 2,
            '$' => q.dollar(true),
            '`' => q.backtick(),
            _ => q.i += 1,
        }
    }
    q.word.map(|w| w.subs).unwrap_or_default()
}

fn analyze(src: &str, depth: usize, taint: &mut HashSet<String>) -> bool {
    if depth > 8 {
        return false;
    }
    let p = parse(src);
    for (id, docs) in &p.docs {
        let _ = id;
        for d in docs.iter().filter(|d| !d.quoted) {
            if doc_subs(&d.body).iter().any(|s| analyze(s, depth + 1, taint)) {
                return true;
            }
        }
    }
    for stmt in &p.stmts {
        for (k, cmd) in stmt.iter().enumerate() {
            for w in cmd.words.iter().chain(&cmd.redir) {
                if w.subs.iter().any(|s| analyze(s, depth + 1, taint)) {
                    return true;
                }
            }
            if check_words(&cmd.words, cmd.id, &stmt[..k], &p, depth, taint) {
                return true;
            }
        }
    }
    false
}

fn check_words(words: &[Word], id: usize, before: &[Cmd], p: &Parsed, depth: usize, taint: &mut HashSet<String>) -> bool {
    // `P=$(pgrep …)` / `for p in $(pgrep …)`: the variable now holds PIDs picked by name
    for w in words.iter().take_while(|w| is_assign(&w.text) || RESERVED.contains(&w.text.as_str())) {
        if is_assign(&w.text) && word_by_name(w, taint, depth) {
            taint.insert(w.text.split('=').next().unwrap_or("").to_string());
        }
    }
    if words.first().is_some_and(|w| w.text == "for") && words.len() > 2 && words[2..].iter().any(|w| word_by_name(w, taint, depth)) {
        taint.insert(words[1].text.clone());
    }
    let r = resolve(words);
    if r.scripts.iter().any(|s| analyze(s, depth + 1, taint)) {
        return true;
    }
    let name = r.name.as_str();
    match name {
        _ if KILLERS.contains(&name) => {
            let (zero, parent) = pkill_shape(&r.args, name == "killall");
            if name == "pkill" || name == "killall" {
                let scoped = name == "pkill" && parent.as_deref().is_some_and(|v| !v.is_empty() && v != "1");
                if zero || scoped {
                    return false;
                }
            }
            true
        }
        "kill" => {
            if r.args.first().is_some_and(|w| w.text == "-0") {
                return false; // a check, sends nothing
            }
            r.args.iter().any(|w| word_by_name(w, taint, depth)) || (r.xargs && producer(before))
        }
        "read" => {
            if producer(before) {
                for w in r.args.iter().filter(|w| !w.text.starts_with('-')) {
                    taint.insert(w.text.clone());
                }
            }
            false
        }
        "export" | "local" | "declare" | "readonly" | "typeset" => {
            for w in r.args.iter().filter(|w| is_assign(&w.text)) {
                if word_by_name(w, taint, depth) {
                    taint.insert(w.text.split('=').next().unwrap_or("").to_string());
                }
            }
            false
        }
        "eval" => {
            let s = r.args.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" ");
            analyze(&s, depth + 1, taint)
        }
        "su" => {
            let mut it = r.args.iter();
            while let Some(a) = it.next() {
                if a.text == "-c" || a.text == "--command" {
                    return it.next().is_some_and(|s| analyze(&s.text, depth + 1, taint));
                }
            }
            false
        }
        "find" => {
            let w: Vec<&Word> = r.args.clone();
            let mut i = 0;
            while i < w.len() {
                if matches!(w[i].text.as_str(), "-exec" | "-execdir" | "-ok" | "-okdir") {
                    let end = w[i + 1..].iter().position(|x| x.text == ";" || x.text == "+").map_or(w.len(), |e| i + 1 + e);
                    let sub: Vec<Word> = w[i + 1..end].iter().map(|x| (*x).clone()).collect();
                    if check_words(&sub, id, &[], p, depth + 1, taint) {
                        return true;
                    }
                    i = end;
                }
                i += 1;
            }
            false
        }
        _ if SHELLS.contains(&name) => {
            let mut i = 0;
            let mut file = false;
            while i < r.args.len() {
                let t = r.args[i].text.as_str();
                if t == "-o" || t == "+o" || t == "--rcfile" || t == "--init-file" {
                    i += 2;
                } else if t.starts_with("--") {
                    i += 1;
                } else if t.starts_with('-') && t.len() > 1 {
                    if t[1..].contains('c') {
                        return r.args.get(i + 1).is_some_and(|s| analyze(&s.text, depth + 1, taint));
                    }
                    i += 1;
                } else {
                    file = true; // a script file: not readable here
                    break;
                }
            }
            if file {
                return false;
            }
            // the script comes on stdin: a heredoc, a here-string, or the stage before
            if p.docs.get(&id).is_some_and(|ds| ds.iter().any(|d| analyze(&d.body, depth + 1, taint))) {
                return true;
            }
            before.last().is_some_and(|prev| {
                let pr = resolve(&prev.words);
                matches!(pr.name.as_str(), "echo" | "printf" | "cat") && analyze(&pr.args.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" "), depth + 1, taint)
            })
        }
        _ => false,
    }
}
