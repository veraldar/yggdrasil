//! What a model wrote as its reply and is none: itself thinking (R0101-16), or a roll-up in place of an answer
//! (R0101-18). Both are read by their own plain marks; anything else is the reply.

/// What the owner reads when nothing of a reply was one.
pub const NO_ANSWER: &str = "I could not finish this answer. Ask me again and I will give it.";

/// R0101-16: is the text of an empty step's retry the model talking to itself? It opens by telling what the owner asked,
/// AND it plans its reply in so many words: 12-31 #11445 and #11451 (12,900 characters). Both, and only these words: a
/// leak that gets through now and then is better than an answer taken away. Asked of that one step alone.
pub fn talks_to_itself(text: &str) -> bool {
    const PLANS: [&str; 10] = [
        "my reply should", "the reply should be", "let me write the reply", "let me write my reply", "let me just answer the owner",
        "let me just answer the user", "let me answer the owner", "let me answer the user", "keep the reply short", "keep my reply short",
    ];
    let t = text.trim_start().to_lowercase().replace('’', "'");
    let t = ["okay", "ok", "so", "right", "hmm"].iter().find_map(|w| t.strip_prefix(w).filter(|r| r.starts_with([',', '.', ' ']))).unwrap_or(&t);
    let t = t.trim_start_matches([',', '.', ' ']);
    let asked = ["the owner", "the user"].iter().find_map(|p| t.strip_prefix(p)).is_some_and(|r| {
        [" asked", " asks", " is asking", " said", " says", " wants", "'s question", "'s message"].iter().any(|v| r.strip_prefix(v).is_some_and(|r| !r.starts_with(char::is_alphanumeric)))
    });
    asked && PLANS.iter().any(|m| t.contains(m))
}

/// R0101-18: a reply that opens with the brain's own heading of a roll-up. MAIN reads its roll-ups as messages of its
/// own and writes one again: whole (12-22 #8344, 25,000 characters), or only the heading above a real answer, twice
/// (01-01 #11695). The heading goes, and under a second one what was said already. What stands under the facts block, the
/// last of a roll-up's own, is the answer; a whole roll-up with nothing under it leaves nothing. Whole = it ends in that
/// block, or carries another block of the brain's, or the list of open items under the heading's own time ("Open as of
/// 12-22 04:50 CET": what a roll-up is told to write). "Open as of this morning: …" is an answer.
pub fn without_roll_up(text: &str) -> String {
    let heads = |l: &str| l.trim_start().starts_with(crate::rollup::HEADING);
    if !heads(text.trim_start()) {
        return text.to_string();
    }
    let bare = |l: &str| l.trim_start_matches(['*', '#', ' ']).to_string();
    let all: Vec<&str> = text.lines().collect();
    // (with the last day's releases in it the facts block has several lines: it ends in ".]"; one cut short has no end)
    let from = all.iter().rposition(|l| bare(l).starts_with(crate::rollup::FACTS)).map_or(0, |i| all[i..].iter().position(|l| l.trim_end().ends_with(".]")).map_or(all.len(), |n| i + n + 1));
    let lines = &all[from..];
    let lists: Vec<String> = all.iter().filter(|l| heads(l)).filter_map(|l| l.trim_start()[crate::rollup::HEADING.len()..].split(';').next()).map(|t| format!("Open as of {t}")).collect();
    let whole = |l: &&str| [crate::rollup::WAITING, crate::rollup::ANSWERS, crate::shipped::KEPT].iter().any(|m| bare(l).starts_with(m)) || lists.iter().any(|m| bare(l).starts_with(m.as_str()));
    if lines.iter().any(whole) {
        return NO_ANSWER.to_string();
    }
    let (mut out, mut headings): (Vec<&str>, usize) = (Vec::new(), 0);
    for l in lines {
        if heads(l) {
            headings += 1;
        } else if headings < 2 || l.trim().is_empty() || !out.contains(l) {
            out.push(l);
        }
    }
    let left = out.join("\n").trim().to_string();
    if left.is_empty() { NO_ANSWER.to_string() } else { left }
}
