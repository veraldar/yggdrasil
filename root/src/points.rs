//! The owner's comments on a page, point by point: what the app sends when he writes under the points of an artifact
//! page, or taps an answer there (branch/lib/artifact-comments.ts): "Comments on /api/artifact/<page>", then
//! "Point 8: yes", "Point 1 (changed): not before Sunday", "Point A1: no".
//!
//! R0101-21 (12-31 23:07, 19 points in one message): what point 8 asks stands on the page, not in any message of MAIN's, and
//! the page was written anew two minutes later. So the points he answers are kept on his message when it comes in
//! (`meta.points`, never rendered to a model), and a quote of "Point 8: yes" is tied to its question by them.

use serde_json::{Value, json};

use crate::AppState;

/// How much of a point's text is kept: its question and the line or two under it.
const KEPT: usize = 400;

/// The page a message comments on, and his words on each point, as `(point, words)`.
pub(crate) fn comments(said: &str) -> Option<(&str, Vec<(String, String)>)> {
    let name = said.trim_start().strip_prefix("Comments on ")?.split_whitespace().next()?.rsplit('/').next()?;
    let mut points: Vec<(String, String)> = Vec::new();
    for l in said.trim_start().lines().skip(1) {
        let head = l.strip_prefix("Point ").and_then(|r| r.split_once(':')).map(|(n, t)| (n.trim_end_matches(" (changed)").trim(), t));
        match head {
            Some((n, t)) if !n.contains(' ') => points.push((n.to_string(), t.trim().to_string())),
            _ => {
                if let Some(p) = points.last_mut() {
                    p.1 = format!("{} {}", p.1, l.trim()).trim().to_string();
                }
            }
        }
    }
    Some((name, points))
}

/// The part of a page that stands under point `n` (`data-comment="n"`).
pub(crate) fn section<'a>(page: &'a str, n: &str) -> Option<&'a str> {
    let mark = format!("data-comment=\"{n}\"");
    let from = page.find(&mark)? + mark.len();
    let to = ["data-comment=", "</section>"].iter().filter_map(|e| page[from..].find(e)).min().map_or(page.len(), |i| from + i);
    Some(&page[from..to])
}

/// `html`, which begins inside a tag, as its words.
fn plain(html: &str) -> String {
    let (mut out, mut tag) = (String::new(), true);
    for c in html.chars() {
        match c {
            '<' => {
                tag = true;
                out.push(' ');
            }
            '>' => tag = false,
            _ if !tag => out.push(c),
            _ => {}
        }
    }
    let out = out.replace("&nbsp;", " ").replace("&#39;", "'").replace("&quot;", "\"").replace("&amp;", "&");
    out.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(KEPT).collect()
}

/// How many points of a page are kept.
const KEPT_POINTS: usize = 80;

/// What the points of the page that `said` comments on ask, for `meta.points`: all of them, so that an answer is tied to the
/// one point its question is closest to. `None` = no such message, or the page cannot be read.
pub(crate) fn asked(st: &AppState, door: &str, said: &str) -> Option<Value> {
    let (name, points) = comments(said)?;
    let page = crate::ledger::page_text(st, door, name)?;
    let all = page.split("data-comment=\"").skip(1).filter_map(|p| p.split('"').next()).map(String::from).take(KEPT_POINTS);
    let kept: serde_json::Map<String, Value> = points.into_iter().map(|(n, _)| n).chain(all).filter_map(|n| section(&page, &n).map(plain).map(|t| (n, json!(t)))).collect();
    (!kept.is_empty()).then_some(Value::Object(kept))
}
