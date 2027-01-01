//! R0101-32 (evaluation 01-01): "live", "shipped" and "gone" in a coordinator's reply, checked against the deploy log.
//!
//! 12-31 22:15 #11529: "The "account & devices ›" button is gone from the settings page", of a commit whose report said
//! "don't put it on a train"; it went live at 23:49. 19:26 #11425: "the slow-disk removal fix are live at home", of a commit
//! "in train 43", live at 22:30. The check there was (claims.rs `done_claim`) asks only whether the session reported
//! "done", and both had.
//!
//! What a sentence is about is found in three steps, the surest first:
//! 1. the commits and branches it names itself: one of them runs, it is true; none does, it is not. A release it names
//!    by its full id decides alone: a unit runs that one, or the sentence is false;
//! 2. else the work its subject names ("the settings-button removal"): each commit a session reported, known by the
//!    session's title, by the words around the commit in its report and by its branch. The best match decides, and on
//!    a tie the one that runs;
//! 3. nothing matches, or the match is another project's (a skin, a page, the public site): nothing is said.
//!
//! Only this root's deploy log is known here, so a sentence about another place ("live on sigyn") is left alone.

use crate::shipped::{Shipped, Stand, commit_words, release_head};
use crate::{AppState, claims, news};
use std::collections::BTreeSet;

/// One piece of work that runs or does not: what it is called, and where its newest commit stands.
#[derive(Debug, Clone)]
pub(crate) struct Work {
    /// the session's title, or the branch
    pub name: String,
    /// the words of its title, and those around its commits and of its branches
    title: BTreeSet<String>,
    about: BTreeSet<String>,
    /// the commit (short), and whether it runs
    commit: String,
    live: bool,
}

/// A claim the log does not bear out.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct NotLive {
    pub sentence: String,
    pub name: String,
    pub commit: String,
}

/// What a session said of its work, for `works`: title, its last words, when it began.
pub(crate) type Said = (String, String, u64);

/// Words that tie nothing: of every sentence about a release, and of every branch.
const COMMON: &[&str] = &[
    "fix", "fixes", "feat", "feature", "branch", "commit", "release", "released", "train", "live", "shipped", "deployed", "gone", "done", "green", "pushed", "merged", "built", "ready", "home", "root", "roots", "new", "old", "now", "all",
    "both", "the", "and", "for", "with", "from", "that", "this", "its", "your", "are", "was", "has", "have", "been", "into", "not", "passes", "passed", "test", "tests", "checks", "check", "page", "session", "lead", "build", "work",
    "one", "two", "three", "last", "first", "before", "after", "since", "still", "more", "other", "version", "update", "change", "changes", "part", "parts", "half", "item", "items", "main", "brain", "app", "bridge", "integrator", "review",
    "confirmed", "verified", "running", "run", "runs", "report", "reports", "says", "said", "late", "tonight", "today", "night", "morning", "every", "each", "only", "also", "than", "then", "who", "what", "which", "when", "while",
];

/// How far back a claim is tied to work by words: what was reported or committed before is no news.
const RECENT_MS: u64 = 48 * 3_600_000;

/// The words of `text` that can tie it to a piece of work: halves of hyphenated words, no plural `s`.
fn topic(text: &str) -> BTreeSet<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|w| w.chars().count() >= 3 && !w.chars().all(|c| c.is_ascii_digit()) && !COMMON.contains(&w.as_str()))
        .map(|w| if w.chars().count() > 4 && w.ends_with('s') && !w.ends_with("ss") { w[..w.len() - 1].to_string() } else { w })
        .collect()
}

/// The branches a text names, and nothing else with a slash in it ("fix/settings-no-account-row").
fn branch_words<'a>(text: &'a str, branches: &[(String, String, u64)]) -> Vec<&'a str> {
    text.split(|c: char| !(c.is_alphanumeric() || "/-_.".contains(c)))
        .map(|w| w.trim_matches(['.', '/', '-']))
        .filter(|w| w.contains('/') && branches.iter().any(|(b, _, _)| b == w))
        .collect()
}

/// A sentence's clauses: cut at `.` `!` `?` `;` before a space, at a colon, a dash and a middle dot.
fn clauses(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let chars: Vec<char> = line.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        let space_next = chars.get(i + 1).is_none_or(|n| n.is_whitespace());
        out.last_mut().unwrap().push(c);
        if matches!(c, '—' | '–' | '·' | '→') || (matches!(c, '.' | '!' | '?' | ';' | ':') && space_next) {
            out.push(String::new());
        }
    }
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

/// Lower-cased words, a comma a word of its own.
fn words(clause: &str) -> Vec<String> {
    clause
        .replace('’', "'")
        .replace(',', " , ")
        .split(|c: char| !(c.is_alphanumeric() || matches!(c, '\'' | '-' | ',' | '/')))
        .map(|w| w.trim_matches(['\'', '-', '/']).to_lowercase())
        .filter(|w| !w.is_empty())
        .collect()
}

const BE: &[&str] = &["is", "are", "was", "were", "been", "it's", "they're", "that's", "has", "have", "all", "both", "now", "just", "already", "fully", "confirmed", "went"];
/// Before the word, one of these makes it no claim of this moment.
const NOT: &[&str] = &[
    "not", "no", "nothing", "never", "none", "neither", "nor", "without", "cannot", "yet", "if", "when", "once", "until", "unless", "before", "whether", "soon", "will", "would", "can", "could", "should", "may", "must", "to", "as", "after",
    "every", "anything", "everything", "what", "which", "that", "who", "how",
];

/// "The red test on `839b3e0a` is gone": what went is the trouble, or a thing of the workshop, never what a release holds.
const WORKSHOP: &[&str] = &["error", "red", "job", "session", "worktree", "folder", "alert", "question", "conflict", "stall"];

/// Where in the words of a clause it says that something is live, shipped or gone; what stands before each is its subject.
fn says(clause: &str, w: &[String]) -> Vec<usize> {
    if clause.ends_with('?') {
        return Vec::new();
    }
    let at = |i: usize| w.get(i).map(String::as_str).unwrap_or("");
    let here = |i: usize| match at(i) {
        "live" => news::says_live(&w[..(i + 2).min(w.len())].join(" ")),
        "shipped" | "deployed" => BE.contains(&at(i - 1)) || i + 1 == w.len() || matches!(at(i + 1), "at" | "in" | "on" | "with" | "," | "and" | "everywhere" | "since"),
        "gone" => BE.contains(&at(i - 1)) && !w[w[..i].iter().rposition(|x| x == "," || x == "and").map_or(0, |k| k + 1)..i].iter().any(|x| WORKSHOP.contains(&x.strip_suffix('s').unwrap_or(x))),
        _ => false,
    };
    // "the version that is live", "once it is live", "nothing is live"
    let unsaid = |i: usize| at(i - 1) == "being" || w[..i].iter().any(|x| NOT.contains(&x.as_str()) || x.ends_with("n't")) || matches!(at(i + 1), "yet" | "soon" | "when" | "once" | "if" | "until");
    (1..w.len()).filter(|&i| here(i) && !unsaid(i)).collect()
}

/// Is what word `i` says a thing of the past ("went live", "deployed at 19:12", "has shipped"), and no claim that it runs
/// now ("is live", "has been live since", "is deployed")?
fn past(w: &[String], i: usize) -> bool {
    let mut aux = w[..i].iter().rev().map(String::as_str).filter(|x| !matches!(*x, "now" | "all" | "both" | "already" | "fully" | "finally" | "just"));
    match aux.next() {
        Some("went" | "was" | "were" | "had") => true,
        Some("is" | "are" | "it's" | "they're" | "that's" | "confirmed") => false,
        Some("been") if w[i] == "live" => aux.next() == Some("had"),
        _ => w[i] != "live",
    }
}

/// Does a sentence that called something live in `after`'s first word go on to say that it was taken back ("was deployed
/// at 20:47 and rolled back at 20:50")? `next`: the clause behind it ("…; it was rolled back at 20:50").
fn taken_back(after: &[String], next: &[String]) -> bool {
    let back = |w: &[String], k: usize| {
        let at = |i: usize| w.get(i).map_or("", String::as_str);
        let end = match at(k) {
            "rolled" | "taken" | "pulled" if at(k + 1) == "back" => k + 2,
            "reverted" | "replaced" => k + 1,
            _ => return false,
        };
        // "… and replaced the old one" did it to another; "… and rolled back if a check fails" has not happened
        !matches!(at(end), "the" | "a" | "an" | "its" | "your" | "that" | "this" | "every" | "all") && !w[end..].iter().any(|x| matches!(x.as_str(), "if" | "when" | "unless"))
    };
    // said of the same thing: nothing but "it was", "then", "3 minutes later" stands before it
    let same = |x: &String| BE.contains(&x.as_str()) || x.chars().all(|c| c.is_ascii_digit()) || matches!(x.as_str(), "it" | "then" | "later" | "again" | "since" | "soon" | "at" | "after" | "minute" | "minutes" | "min" | "hour" | "hours" | "an" | "a" | "few" | "but" | "and" | ",");
    let opens = |w: &[String], from: usize| (from..w.len()).take_while(|&k| k == from || same(&w[k - 1])).any(|k| back(w, k));
    let goes_on = (1..after.len()).filter(|&k| matches!(after[k].as_str(), "," | "and" | "but" | "then")).any(|k| opens(after, k + 1));
    goes_on || opens(next, 0)
}

/// A chunk with one of these is a statement of its own, not the first half of a list ("… is merged, and the fix is live").
const VERBS: &[&str] = &["is", "are", "was", "were", "has", "have", "had", "got", "who", "passed", "went", "runs", "run", "reports", "says", "said", "waits", "it", "holds", "merged", "pushed", "built", "fixed", "found"];

/// How many of the words before "live" are its subject: what stands after them says what was done to it ("is merged,
/// deployed and").
fn subject_end(before: &[String]) -> usize {
    let mut end = before.len();
    // (only after an "is": "the feed is live" keeps its feed)
    while let Some(k) = before[..end].iter().rposition(|x| !(x.ends_with("ed") || matches!(x.as_str(), "done" | "built" | "green" | "and" | ","))).filter(|&k| BE.contains(&before[k].as_str())) {
        end = k;
    }
    while end > 0 && (BE.contains(&before[end - 1].as_str()) || matches!(before[end - 1].as_str(), "done" | "merged" | "built" | "tested" | "fixed" | "and" | "verified")) {
        end -= 1;
    }
    end
}

/// The things the subject names: "the schedule app 0.2.0 and the slow-disk removal fix" are two.
fn subjects(before: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for chunk in before[..subject_end(before)].split(|x| x == "," || x == "and").rev() {
        if chunk.iter().any(|x| VERBS.contains(&x.as_str())) {
            // (the nearest one still counts for what stands after its verb: nothing)
            break;
        }
        if !chunk.is_empty() {
            out.push(chunk.join(" "));
        }
    }
    out
}

/// The work the sessions reported and the branches of the repository, each as it stands by the log.
pub(crate) fn works(log: &Shipped, said: &[Said], branches: &[(String, String, u64)]) -> Vec<Work> {
    let short = |w: &str| w[..w.len().min(8)].to_string();
    let mut out = Vec::new();
    for (title, text, born) in said {
        let (mut about, mut live, mut not): (BTreeSet<String>, Option<String>, Option<(u64, String)>) = Default::default();
        for clause in text.lines().flat_map(clauses) {
            for c in commit_words(&clause) {
                let stand = log.stand(c);
                match stand {
                    Stand::Live { made, .. } if made >= *born => live = Some(short(c)),
                    Stand::NotLive { made } if made >= *born => not = not.max(Some((made, short(c)))),
                    _ => continue,
                }
                about.extend(topic(&clause));
            }
            for b in branch_words(&clause, branches) {
                about.extend(topic(b));
            }
        }
        let Some(commit) = live.clone().or(not.map(|n| n.1)) else { continue };
        out.push(Work { name: title.clone(), title: topic(title), about, commit, live: live.is_some() });
    }
    // (a branch left lying ties by one common word, "film", "listen": a claim about news is not about that)
    let newest = branches.iter().map(|b| b.2).max().unwrap_or(0);
    for (name, head, touched) in branches {
        let stand = log.stand(head);
        if matches!(stand, Stand::NotLive { .. }) && touched + RECENT_MS < newest {
            continue;
        }
        let leaf = topic(name.split_once('/').map_or(name.as_str(), |x| x.1));
        if stand != Stand::Unknown && !leaf.is_empty() {
            out.push(Work { name: name.clone(), title: leaf, about: BTreeSet::new(), commit: short(head), live: matches!(stand, Stand::Live { .. }) });
        }
    }
    out
}

/// How well `subject` names `work`: the words they share, 0 when that is too little to say so. Two words out of a report,
/// "comment" and "field", are no name when the title has neither: an integrator's report speaks of everything.
fn ties(subject: &BTreeSet<String>, work: &Work) -> usize {
    let title = subject.intersection(&work.title).count();
    let about = subject.iter().filter(|w| !work.title.contains(*w) && work.about.contains(*w)).count();
    // (one word that is all of both: "the worldtree digest" is not the branch worldtree-live)
    let whole = title == 1 && work.title.len() == 1 && subject.len() == 1;
    // ("the settings" alone are a place in the app, like "the page")
    let long = title == 1 && subject.len() == 1 && subject.iter().any(|w| w.chars().count() >= 7 && w != "setting");
    if (title > 0 && title + about >= 2) || about >= 3 || whole || long { title + about } else { 0 }
}

/// The first "live", "shipped" or "gone" of `text` the log does not bear out. `places`: the other roots' names, lower-cased.
pub(crate) fn not_live(log: &Shipped, text: &str, works: &[Work], branches: &[(String, String, u64)], places: &[String]) -> Option<NotLive> {
    const ELSEWHERE: &[&str] = &["sigyn", "vps", "veraldar", "github", "public", "site", "website", "twin", "rig", "artifact", "mac", "skin", "lab", "joined"];
    let mut code = false;
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            code = !code;
        }
        if code || line.contains("/api/artifact/") || line.trim_start().starts_with('>') {
            continue;
        }
        let plain = line.replace(['*', '`'], "");
        let mut named_before: Vec<String> = Vec::new();
        let all = clauses(&plain);
        for (n, clause) in all.iter().enumerate() {
            let w = words(clause);
            let next = all.get(n + 1).map(|c| words(c)).unwrap_or_default();
            // (the head inside a release's id is no commit it names beside it)
            let releases = w.iter().filter(|x| release_head(x).is_some()).map(|x| (x.clone(), x.clone()));
            let named: Vec<(String, String)> = commit_words(&clause)
                .into_iter()
                .filter(|c| w.iter().any(|x| x.contains(c) && release_head(x).is_none()))
                .map(|c| (c.to_string(), c.to_string()))
                .chain(releases)
                .chain(branch_words(&clause, branches).into_iter().filter_map(|b| branches.iter().find(|x| x.0 == b).map(|x| (b.to_string(), x.1.clone()))))
                .collect();
            let copy = w.windows(2).any(|x| x[0] == "test" && matches!(x[1].as_str(), "copy" | "copies"));
            // (the log holds the units of this root, and the trunk is none of them)
            let trunk = w.windows(3).any(|x| x[0] == "on" && x[1] == "the" && x[2] == "trunk");
            let here = !copy && !trunk && !w.iter().any(|x| ELSEWHERE.contains(&x.as_str()) || places.iter().any(|p| p == x));
            let said = |name: &str, commit: &str| {
                let commit = release_head(commit).unwrap_or(commit);
                NotLive { sentence: clause.chars().take(160).collect(), name: name.to_string(), commit: commit[..commit.len().min(8)].to_string() }
            };
            let stands = |ids: &[String]| ids.iter().map(|c| (c.clone(), log.stand(c))).filter(|s| s.1 != Stand::Unknown).collect::<Vec<_>>();
            let (mut from, mut went): (usize, Vec<String>) = (0, Vec::new());
            for i in says(clause, &w).into_iter().filter(|&i| here && !taken_back(&w[i..], &next)) {
                // what it names past the next comma or "and" is another matter ("… is live, and the switch (fix/x) is queued")
                // or a "while" and the like ("… is live, without abc")
                let ends = |k: usize| w[k..].iter().position(|x| matches!(x.as_str(), "," | "and" | "while" | "without" | "but" | "ahead" | "before")).map_or(w.len(), |n| k + n);
                let mut upto = ends(i);
                // ("… is live at home, release 2026…, commit abc": an id alone after the comma is still of it)
                while w.get(upto).is_some_and(|x| x == ",") {
                    let next = ends(upto + 1);
                    let (ids, rest): (Vec<&String>, Vec<&String>) = w[upto + 1..next].iter().partition(|x| named.iter().any(|n| n.0 == **x));
                    if ids.is_empty() || !rest.iter().all(|x| matches!(x.as_str(), "commit" | "release" | "branch" | "in" | "as")) {
                        break;
                    }
                    upto = next;
                }
                let of_it = |c: &str| w[from..upto].iter().any(|x| x.contains(&c.to_lowercase()));
                // (that a release is gone is no claim against the log; and work that is "live since 00:08 in 2026…" runs
                // on in the releases after that one, 12-28 #10185: a replaced one counts only as what is called live itself,
                // and only now: that it "went live at 00:08" stays true)
                let over = past(&w, i);
                let counts = |id: &str| release_head(id).is_none() || (w[i] != "gone" && (!log.was_deployed(id) || (!over && w[from..i].iter().any(|x| x == id))));
                let mut own = stands(&named.iter().filter(|n| of_it(&n.0) && counts(&n.1)).map(|n| n.1.clone()).collect::<Vec<_>>());
                let subjects: Vec<String> = subjects(&w[from..i]).into_iter().filter(|s| !named.iter().any(|n| release_head(&n.1).is_some() && s.contains(&n.1))).collect();
                // "The fix (abc) is pushed; it is live" (not "… the next release is merged and live": that names its own)
                let back = |x: &String| matches!(x.as_str(), "it" | "it's" | "that" | "this" | "both" | "they");
                let goes_on = w[from..i].iter().any(back) && w[from..from + subject_end(&w[from..i])].iter().all(|x| back(x) || BE.contains(&x.as_str()) || matches!(x.as_str(), "," | "and"));
                if own.is_empty() && goes_on {
                    own = stands(&named_before).into_iter().filter(|s| release_head(&s.0).is_none() || (w[i] != "gone" && !(over && log.was_deployed(&s.0)))).collect();
                }
                // "Release 2026… deployed at 19:12 and is live at home": the second half has no name of its own
                if own.is_empty() && !over && w[from..i].iter().all(|x| BE.contains(&x.as_str()) || matches!(x.as_str(), "," | "and")) {
                    own = stands(&went);
                }
                if over {
                    went.extend(named.iter().filter(|n| release_head(&n.1).is_some() && w[from..i].contains(&n.1)).map(|n| n.1.clone()));
                }
                from = upto;
                if let Some((id, _)) = own.iter().find(|s| matches!(s.1, Stand::NotLive { .. }) && release_head(&s.0).is_some()) {
                    return Some(said(id, id));
                }
                if !own.is_empty() {
                    if own.iter().all(|s| matches!(s.1, Stand::NotLive { .. })) {
                        let name = named.iter().find(|n| n.1 == own[0].0).map_or(own[0].0.as_str(), |n| n.0.as_str());
                        return Some(said(name, &own[0].0));
                    }
                    continue;
                }
                for s in subjects.iter().map(|s| topic(s)) {
                    let best = works.iter().map(|k| (ties(&s, k), k.live, k)).filter(|k| k.0 > 0).max_by_key(|k| (k.0, k.1));
                    if let Some((_, false, k)) = best {
                        // work that runs and has all the words of this one's name may be what is meant
                        if !k.title.is_empty() && works.iter().any(|o| o.live && o.title.is_superset(&k.title)) {
                            continue;
                        }
                        return Some(said(&k.name, &k.commit));
                    }
                }
            }
            named_before.extend(named.into_iter().map(|n| n.1));
        }
    }
    None
}

/// `not_live` for a reply of the coordinator `door`: every session of the last two days, closed ones too.
pub(crate) fn check(st: &AppState, door: &str, text: &str) -> Option<NotLive> {
    let log = crate::shipped::load(&st.data_dir);
    if !log.knows_git() || !text.lines().flat_map(clauses).any(|c| !says(&c, &words(&c)).is_empty()) {
        return None;
    }
    let since = crate::now_ms().saturating_sub(RECENT_MS);
    let said: Vec<Said> = {
        let sessions = st.sessions.lock().unwrap();
        let of = |s: &&crate::Session| s.info["id"] != door && s.info["card"].is_object() && !crate::tree::is_test(s) && s.info["time"]["updated"].as_u64().unwrap_or(0) >= since;
        sessions.values().filter(of).map(|s| (s.info["title"].as_str().unwrap_or_default().to_string(), crate::shipped::last_words(s), s.info["time"]["created"].as_u64().unwrap_or(0))).collect()
    };
    let branches = log.branches();
    log.learn(said.iter().map(|s| s.1.as_str()).chain(branches.iter().map(|b| b.1.as_str())).chain([text]));
    let places: Vec<String> = st.config.peers.names().iter().flat_map(|n| [n.to_lowercase(), st.config.peers.label(n).to_lowercase()]).collect();
    not_live(&log, text, &works(&log, &said, &branches), &branches, &places)
}

// ── R0101-34: a summary line that says "live" or "green" where its own report does not ──
//
// 12-31 19:13 #11404: the report said "The schedule app 0.2.0 is ready at home. Tap "update" on its card to turn it on.",
// its `state:` line "Schedule app 0.2.0 is live on the home root.", and MAIN told the owner "live at home" (#11405). The
// owner's page stayed on 0.1.0 and they asked about it twice. The line is a model's reading of the report (tree.rs `digest`).

/// Un-says what follows it in its clause.
const UNSAID: &[&str] = &["not", "no", "nothing", "never", "none", "neither", "without", "cannot", "yet", "if", "when", "once", "until", "unless", "before", "whether", "soon", "will", "would", "should", "awaiting", "waits", "waiting", "needs", "pending"];
/// After "live", "shipped": it is a state then, not a kind of thing ("the live release", "live data").
const STATE_NEXT: &[&str] = &["", ",", "at", "on", "in", "since", "now", "and", "for", "with", "everywhere", "to", "as", "from", "too", "again", "already", "there", "here", "after", "via", "but", "under", "around", "about", "until"];

/// Does a clause of `text` say one of `is`, and nothing before it in the clause un-say it?
fn states(text: &str, is: &[&str], next: &[&str]) -> bool {
    text.lines().flat_map(clauses).any(|c| {
        let w: Vec<String> = words(&c.replace(['*', '`', '(', ')', '"'], " "));
        let at = |i: usize| w.get(i).map(String::as_str).unwrap_or("");
        (0..w.len()).any(|i| {
            is.contains(&at(i))
                && (next.is_empty() || next.contains(&at(i + 1)) || at(i + 1).chars().all(|c| !c.is_alphabetic()))
                // "the live release" is a kind of thing; "the live release is 797938c6" says it
                && (!matches!(at(i.wrapping_sub(1)), "the" | "a" | "being" | "on") || at(i + 2) == "is")
                && !matches!(at(i + 1), "by" | "yet" | "once" | "when" | "if" | "until" | "soon")
                && !w[w[..i].iter().rposition(|x| x == ",").map_or(0, |k| k + 1)..i].iter().any(|x| UNSAID.contains(&x.as_str()) || x.ends_with("n't"))
        })
    })
}

/// The word a card's line says and its report does not: "live" or "green". `runs`: the deploy log has the work live.
pub(crate) fn unsaid(line: &str, report: &str, runs: bool) -> Option<&'static str> {
    const LIVE: &[&str] = &["live", "shipped", "deployed"];
    if !runs && states(line, LIVE, STATE_NEXT) && !states(report, LIVE, &[]) && !states(report, &["released", "installed", "published", "serving"], &[]) {
        return Some("live");
    }
    const PASSED: &[&str] = &["green", "pass", "passes", "passed", "passing", "succeeded", "ok", "clean", "healthy", "rc=0"];
    let none_red = || ["0 failed", "no failures", "no failure", "no red", "none failed", "nothing failed", "0 failures", "0 red", "✓", "✅"].iter().any(|x| report.to_lowercase().contains(x));
    (states(line, &["green"], &[]) && !states(report, PASSED, &[]) && !none_red()).then_some("green")
}

/// What the loop says, once, when a reply calls work live that no release holds.
pub(crate) fn retry_text(c: &NotLive) -> String {
    if release_head(&c.name).is_some() {
        return format!(
            "(Checked before it reaches the user: your reply says \"{}\", but by the deploy log no unit of this root runs release {}. \
             Say where it stands (built, waiting for its deploy, replaced by a newer one), and do not call it live. {})",
            c.sentence,
            c.name,
            claims::NOT_FROM_USER
        );
    }
    format!(
        "(Checked before it reaches the user: your reply says \"{}\", but by the deploy log \"{}\" is NOT LIVE: its commit {} runs nowhere on this root yet. \
         Say where it stands by its last report (built, pushed, waiting for a release), and do not call it live, shipped or gone. {})",
        c.sentence,
        c.name,
        c.commit,
        claims::NOT_FROM_USER
    )
}

/// The reply as the user gets it when the retry still says it. `spoken`: it is read out, so no id of a commit or a release.
pub(crate) fn mark(text: &str, c: &NotLive, spoken: bool) -> String {
    let text = text.trim_end();
    match (release_head(&c.name).is_some(), spoken) {
        (true, true) => format!("{text}\n\n(not live: that release does not run here)"),
        (true, false) => format!("{text}\n\n(not live: no unit runs release {})", c.name),
        (false, true) => format!("{text}\n\n(not live yet: \"{}\")", c.name),
        (false, false) => format!("{text}\n\n(not live yet: \"{}\", commit {})", c.name, c.commit),
    }
}
