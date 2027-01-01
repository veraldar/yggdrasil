//! Where the brain's own notes go on a reply that ends with its feeling plan: after the words, ahead of the plan.
//! The plan has two forms: the tagged `<feel>…</feel>` block, and the FLATTENED tail the old speech shaping left
//! (`… feel calm "I'll fix": determined, inviting /feel`, MAIN still writes it). The phone reads the flattened one
//! only as the very end of the reply (branch/lib/feel-plan.ts `degradedFeel`), so anything after it shows the whole
//! plan in the chat.

/// Takes the plan that closes `text` off it, with the space before it, so that a note pushed onto `text` and the
/// returned tail pushed after that stand in the right order. The tail always starts with a space or a newline.
/// "": no plan closes the text, which is then left as it is.
pub(crate) fn cut_plan(text: &mut String) -> String {
    let Some(at) = closing_plan(text) else { return String::new() };
    let words = text[..at].trim_end().len();
    let tail = text.split_off(words);
    if tail.starts_with(char::is_whitespace) { tail } else { format!("\n\n{tail}") }
}

/// The byte the closing plan starts at. With `<feel>` blocks in the text: the first of those that end it (words
/// after the last one: none closes it). Without one: a flattened tail — the phone's order (`stripFeel`).
pub(crate) fn closing_plan(text: &str) -> Option<usize> {
    let blocks = crate::split_feel_blocks(text).1;
    if blocks.is_empty() {
        return flat_start(text);
    }
    let (mut end, mut at) = (text.trim_end().len(), None);
    for block in blocks.iter().rev() {
        let Some(before) = text[..end].strip_suffix(block.trim_end()) else { break };
        (at, end) = (Some(before.len()), before.trim_end().len());
    }
    at
}

/// `degradedFeel` of branch/lib/feel-plan.ts, the same rule (branch/lib/flat-plan-cases.json holds both to it): a
/// bare `feel` from which the text reads as a plan to its very end.
fn flat_start(s: &str) -> Option<usize> {
    let lower = s.to_ascii_lowercase(); // keeps every byte offset
    lower.match_indices("feel").map(|(i, _)| i).find(|&i| {
        let after = &s[i + 4..];
        s[..i].chars().next_back().is_none_or(char::is_whitespace) && after.starts_with(char::is_whitespace) && flat_body(after)
    })
}

/// `flattenedBody` there: at most 3 words, then `"words": word[, word]…` items, then `/feel` or the end.
fn flat_body(mut t: &str) -> bool {
    /// takes the words (each maybe with a comma) off the front: how many
    fn words(t: &mut &str) -> usize {
        let mut n = 0;
        loop {
            *t = t.trim_start();
            let rest = t.trim_start_matches(|c: char| c.is_ascii_alphabetic());
            if rest.len() == t.len() {
                return n;
            }
            *t = rest.strip_prefix(',').unwrap_or(rest);
            n += 1;
        }
    }
    let head = words(&mut t);
    if head > 3 {
        return false;
    }
    let (mut items, mut closed) = (0, false);
    loop {
        t = t.trim_start();
        if t.is_empty() {
            break;
        }
        if let Some(rest) = t.strip_prefix("/feel") {
            if !rest.trim_start().is_empty() {
                return false; // more text after the plan: not a tail
            }
            closed = true;
            break;
        }
        let Some(quoted) = t.strip_prefix('"') else { return false };
        let Some((quote, rest)) = quoted.split_once('"') else { break }; // a quote cut by the word cap
        t = rest.trim_start();
        let Some(rest) = t.strip_prefix(':') else {
            if t.is_empty() {
                break; // cut after the quote
            }
            return false;
        };
        t = rest;
        if words(&mut t) == 0 || quote.trim().is_empty() {
            if t.is_empty() {
                break; // cut after the colon
            }
            return false;
        }
        items += 1;
    }
    // a plan, not prose: at least one "words": item, or a start feeling closed by /feel
    items > 0 || (closed && head > 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The cases the phone's rule is tested with too (lib/flat-plan-cases.test.mjs): `words`, then the plan after a
    /// space, or no plan and `words` is the whole text.
    #[test]
    fn the_brain_and_the_phone_find_the_same_flat_plan() {
        let cases: serde_json::Value = serde_json::from_str(include_str!("../../branch/lib/flat-plan-cases.json")).unwrap();
        let cases = cases.as_array().unwrap();
        assert!(cases.iter().any(|c| c["plan"].is_null()) && cases.iter().any(|c| c["plan"].is_string()));
        for c in cases {
            let words = c["words"].as_str().unwrap();
            let plan = c["plan"].as_str();
            let whole = plan.map_or(words.to_string(), |p| format!("{words} {p}"));
            let mut left = whole.clone();
            let tail = cut_plan(&mut left);
            assert_eq!(left, words, "{whole:?}");
            assert_eq!(tail, plan.map_or(String::new(), |p| format!(" {p}")), "{whole:?}");
        }
    }

    #[test]
    fn only_the_tagged_blocks_that_end_the_text_are_cut() {
        let (a, b) = ("<feel>\ncalm\n</feel>", "<feel>\nproud\n</feel>");
        for (text, words, tail) in [
            (format!("One.\n\n{a}"), "One.", format!("\n\n{a}")),
            (format!("One.\n\n{a}\n{b}\n"), "One.", format!("\n\n{a}\n{b}\n")),
            (format!("One. {a} Two.\n{b}"), "", format!("\n{b}")),
            ("One.\n\n<feel>\ncalm".to_string(), "One.", "\n\n<feel>\ncalm".to_string()),
            (format!("{a}"), "", format!("\n\n{a}")), // nothing but the plan: a note still stands apart from it
        ] {
            let mut left = text.clone();
            assert_eq!(cut_plan(&mut left), tail, "{text:?}");
            if !words.is_empty() || text.starts_with('<') {
                assert_eq!(left, words, "{text:?}");
            }
        }
        // words after the last block, a block named in code, and prose: nothing closes the text
        for text in [format!("One.\n{a}\nTwo."), "Write `<feel>calm</feel>`".to_string(), "One <feel> tag `x`.".replace("<feel>", "feel")] {
            let mut left = text.clone();
            assert_eq!(cut_plan(&mut left), "", "{text:?}");
            assert_eq!(left, text);
        }
    }
}
