//! R1226-7 / R1226-8: does a report say that something is live — a result the user can use now — whatever else
//! of its session goes on? A lead reports a release while its other sub-sessions run (12-25: four of them), or in
//! one reply with a question; its status then says `working` / `blocked`, never that there is news.
//!
//! Two ways to say it: a line that begins with `RESULT:` (what `LEAD_PROMPT` asks for), or a sentence of the
//! report's first paragraph that states it: "The mute key is live since 19:35", "… went live at 18:18", "the bug
//! is fixed and live". Tried on the 10 563 finished replies on this root up to 12-26.

use std::collections::HashSet;

/// Before "live" in its sentence, one of these says it is not so, not yet, or no news ("still live").
const NOT_NEWS: &[&str] =
    &["not", "no", "nothing", "never", "none", "neither", "nor", "without", "cannot", "yet", "still", "if", "when", "once", "until", "unless", "before", "whether", "soon"];
/// Between the verb and "live": "is now live", "are both live".
const BETWEEN: &[&str] = &["now", "all", "both", "fully", "finally", "again", "also"];
/// What a session runs for its own work is "live" too, and that is no result: "both sub-sessions are live".
const MACHINERY: &[&str] = &["session", "sessions", "sub-session", "sub-sessions", "rig", "rigs", "twin", "twins", "run", "runs", "unit", "units"];

/// The sentence (or the `RESULT:` line) that gives the news; `None` = it gives none.
pub fn news_in(reply: &str) -> Option<String> {
    let marked = reply.lines().find_map(|l| {
        let said = l.trim_start_matches([' ', '\t', '*', '_', '-', '#']).strip_prefix("RESULT:")?.trim_matches(['*', '_', ' ', '\t']);
        let low = said.to_lowercase();
        (!said.is_empty() && !low.starts_with("none") && !low.starts_with("nothing")).then(|| said.to_string())
    });
    let said = marked.or_else(|| {
        let first = reply
            .split("\n\n")
            .map(|p| p.lines().filter(|l| !l.trim_start().starts_with('#')).collect::<Vec<_>>().join("\n"))
            .find(|p| !p.trim().is_empty())?;
        // (a question's own words are the question's)
        let lines: Vec<String> = first.lines().take_while(|l| crate::asks::question_in(l).is_none()).map(|l| l.replace(['*', '`'], "")).collect();
        lines.iter().flat_map(|l| sentences(l)).find(|s| says_live(s))
    })?;
    Some(crate::tree::one_line(&said, 300))
}

/// R1228-9: was the user told already that this release is live, in other words? (12-28 00:12, #10160: "It went live at
/// 00:08; I've already checked and reported it" counted as new and was ordered told again.) `news` is the report's
/// (`news_in`), `body` the report, `told` the news of the same session's earlier reports, `roots` the other roots'
/// names. The release is matched by its commit, and where it is live by the place: "live on all six roots" is news
/// after "live at home". News that names no release, here or in what stands ahead of it, is never matched.
pub fn release_told(news: &str, body: &str, told: &[&str], roots: &[String]) -> bool {
    let mut ids = releases(&statement(news));
    if ids.is_empty() {
        ids = named_ahead(news, body);
    }
    if ids.is_empty() {
        return false;
    }
    let of_these: Vec<(HashSet<String>, HashSet<String>)> =
        told.iter().map(|t| statement(t)).map(|t| (releases(&t), places(&t, roots))).filter(|(r, _)| !r.is_disjoint(&ids)).collect();
    let known = |p: &String| of_these.iter().any(|(_, at)| at.contains(p));
    let everywhere = known(&ROOTS.to_string());
    ids.iter().all(|i| of_these.iter().any(|(r, _)| r.contains(i))) && places(&statement(news), roots).iter().all(|p| known(p) || (everywhere && p != HOME))
}

/// The sentences of the news that say it is live; the whole of it when none does (a `RESULT:` line in other words).
/// What follows them is about something else: "Train 18 is live at home. The six joined roots still run the old one."
fn statement(news: &str) -> String {
    let live: Vec<String> = sentences(&news.replace(['*', '`'], "")).into_iter().filter(|s| says_live(s)).collect();
    if live.is_empty() { news.to_string() } else { live.join(" ") }
}

/// The releases a text names, by commit: `20261227-0130-8147db27`, `8147db27`, `v1.2.2-686-g8158e658`.
fn releases(text: &str) -> HashSet<String> {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || c == '-'))
        .filter_map(|w| {
            let last = w.trim_matches('-').rsplit('-').next()?;
            let sha = last.strip_prefix('g').unwrap_or(last);
            // eight digits alone are a date, unless a release id ends in them
            let is_sha = sha.len() == 8 && sha.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')) && (sha.contains(|c: char| c.is_ascii_alphabetic()) || w.matches('-').count() == 2);
            is_sha.then(|| sha.to_string())
        })
        .collect()
}

/// The release that "it" means: the ones named ahead of the news in its own paragraph ("the late notice for the
/// weather release (20261227-2256-85b12104). It went live at 00:08"). Not one named after it: that may be the next.
fn named_ahead(news: &str, body: &str) -> HashSet<String> {
    let news = news.trim_end_matches('…');
    body.split("\n\n").map(|p| crate::tree::one_line(&p.replace(['*', '`'], ""), usize::MAX)).find_map(|p| p.find(news).map(|i| releases(&p[..i]))).unwrap_or_default()
}

const HOME: &str = "home";
const ROOTS: &str = "roots";

/// Where the news says it is live: home (also when it names no place), roots by name, or "the roots".
fn places(text: &str, roots: &[String]) -> HashSet<String> {
    let mut at: HashSet<String> = HashSet::new();
    for w in text.to_lowercase().split(|c: char| !(c.is_alphanumeric() || c == '-')) {
        match w {
            HOME => at.extend([HOME.to_string()]),
            ROOTS => at.extend([ROOTS.to_string()]),
            "everywhere" => at.extend([HOME.to_string(), ROOTS.to_string()]),
            _ if roots.iter().any(|r| r == w) => at.extend([w.to_string()]),
            _ => {}
        }
    }
    if at.is_empty() {
        at.insert(HOME.to_string());
    }
    at
}

/// Cut after `.` `!` `?` `;` before a space, so a version or a file name stays whole.
fn sentences(line: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        out.last_mut().unwrap().push(c);
        if matches!(c, '.' | '!' | '?' | ';') && chars.peek().is_some_and(|n| n.is_whitespace()) {
            out.push(String::new());
        }
    }
    out.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

pub(crate) fn says_live(sentence: &str) -> bool {
    if sentence.ends_with('?') {
        return false;
    }
    let low = sentence.to_lowercase().replace('’', "'");
    let w: Vec<&str> = low.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '-')).map(|x| x.trim_matches(['\'', '-'])).filter(|x| !x.is_empty()).collect();
    (0..w.len()).any(|i| {
        if w[i] != "live" || matches!(w.get(i + 1), Some(&("yet" | "soon"))) || w[..i].iter().any(|x| NOT_NEWS.contains(x) || x.ends_with("n't")) {
            return false;
        }
        let mut before = &w[..i];
        // "is built, tested and live"
        if before.last() == Some(&"and") {
            before = &before[..before.len().saturating_sub(2)];
            while before.last().is_some_and(|x| x.ends_with("ed") || matches!(*x, "done" | "built")) {
                before = &before[..before.len() - 1];
            }
        }
        while before.last().is_some_and(|x| BETWEEN.contains(x)) {
            before = &before[..before.len() - 1];
        }
        let Some((verb, subject)) = before.split_last() else { return false };
        matches!(*verb, "is" | "are" | "went" | "been" | "it's" | "they're")
            // "the version that is live" names a thing, it reports nothing
            && !subject.last().is_some_and(|s| matches!(*s, "that" | "which" | "what") || MACHINERY.contains(s))
    })
}

#[cfg(test)]
mod tests {
    use super::news_in;

    /// The leads' own words, 12-08 to 12-26.
    #[test]
    fn says_what_went_live() {
        for (reply, news) in [
            ("**The listen button fix went live on the phone at 18:18.** Both apps run the new version.", "The listen button fix went live on the phone at 18:18."),
            ("**The classic | new button is live since 23:10**, on the phone app and the voice helper.", "The classic | new button is live since 23:10, on the phone app and the voice helper."),
            ("The bug is fixed and live: a tap on a root tile now opens that root's MAIN. The owner was right.", "The bug is fixed and live: a tap on a root tile now opens that root's MAIN."),
            ("The data-leak fix is live: walled-off pages (`.live.html`) can no longer send anything out.", "The data-leak fix is live: walled-off pages (.live.html) can no longer send anything out."),
            ("Header editing and the skin install buttons have been live since 03:35, and the health check is green.", "Header editing and the skin install buttons have been live since 03:35, and the health check is green."),
            ("# Voice\n\nBuilt, tested. It’s now live.", "It’s now live."),
            ("The switch is built, tested and live.", "The switch is built, tested and live."),
            ("Two sub-sessions still run.\n\n**RESULT:** the session list shows 25 rows on both doors", "the session list shows 25 rows on both doors"),
        ] {
            assert_eq!(news_in(reply).as_deref(), Some(news), "{reply}");
        }
    }

    #[test]
    fn progress_is_no_news() {
        for reply in [
            "**The mute key is built and passed my code review, but it isn't live yet.** The bar matches the drawing.",
            "None of this is live, so your hands-free doesn't have this problem.",
            "**The mute key is still live.** Another session released new apps at 20:18.",
            "Building starts once skins are live.",
            "It goes live tonight if every check passes.",
            "The switch build has rebased its branch onto the release that went live at 17:07; it isn't deployed.",
            "**I found and fixed a bug that's live now in classic, the default.**",
            "S3's rig is live as the `skinsah-*` units, with run5 in progress. Both sub-sessions are live.",
            "I checked the live release and its live pages.",
            "Is it live? Not that I can see.",
            "The tests run.\n\nThe old version is live since 15:22.",
            "QUESTION: The fix is live. May I close the lead? I suggest yes.",
            "RESULT: none",
            "RESULT:",
            "",
        ] {
            assert_eq!(news_in(reply), None, "{reply}");
        }
    }
}
