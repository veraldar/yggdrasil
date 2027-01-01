//! What a model wrote as its reply and is none: itself thinking (R0101-16), or a roll-up in place of an answer
//! (R0101-18). Both are read by their own plain marks; anything else is the reply.

/// What the owner reads when nothing of a reply was one.
pub const NO_ANSWER: &str = "I could not finish this answer. Ask me again and I will give it.";

/// "The owner asked …", "The user's question is …": who is spoken to is spoken of.
fn speaks_of_the_owner(text: &str) -> bool {
    let t = text.trim_start().to_lowercase();
    let t = ["okay", "ok", "so", "right", "hmm"].iter().find_map(|w| t.strip_prefix(w).filter(|r| r.starts_with([',', '.', ' ']))).unwrap_or(&t);
    let t = t.trim_start_matches([',', '.', ' ']);
    ["the owner", "the user", "he asked", "he says", "he said", "he wants"].iter().any(|p| t.strip_prefix(p).is_some_and(|r| !r.starts_with(char::is_alphanumeric)))
}

/// The reply is being planned, not given.
fn plans_the_reply(text: &str) -> bool {
    const MARKS: [&str; 16] = [
        "my reply should", "my reply is", "my reply to", "the reply to the owner", "the reply to the user", "so the reply", "write the reply",
        "write my reply", "keep the reply", "let me re-read", "let me reread", "let me answer the", "let me just", "let me reconsider",
        "i should reply", "i should answer",
    ];
    let t = text.to_lowercase();
    MARKS.iter().any(|m| t.contains(m))
}

/// R0101-16: the text of an empty step's retry without the model talking to itself. 12-31: #11445 and #11451 (12,900
/// characters) were nothing else; #11495 opened with one such paragraph and answered under it. Only for that retry: on
/// any other turn "The owner's word, verbatim: …" opens a message MAIN passes on.
pub fn without_self_talk(text: &str) -> String {
    if !speaks_of_the_owner(text) {
        return text.to_string();
    }
    if plans_the_reply(text) {
        return String::new();
    }
    text.trim_start().split_once("\n\n").map_or(String::new(), |(_, rest)| rest.trim_start().to_string())
}

/// R0101-18: a reply that opens with the brain's own heading of a roll-up. MAIN reads its roll-ups as messages of its
/// own and writes one again: whole, with the list or the facts a roll-up ends in (12-22 #8344, 25,000 characters), or
/// only the heading above a real answer, twice (01-01 #11695). The heading goes, and under a second one what was said
/// already; of a whole roll-up nothing stays.
pub fn without_roll_up(text: &str) -> String {
    let heads = |l: &str| l.trim_start().starts_with(crate::rollup::HEADING);
    if !heads(text.trim_start()) {
        return text.to_string();
    }
    let ends_as_one = |l: &str| {
        let l = l.trim_start_matches(['*', '#', ' ']);
        ["Open as of ", crate::rollup::FACTS, crate::rollup::ANSWERS, crate::shipped::KEPT].iter().any(|m| l.starts_with(m))
    };
    if text.lines().any(ends_as_one) {
        return NO_ANSWER.to_string();
    }
    let (mut out, mut headings): (Vec<&str>, usize) = (Vec::new(), 0);
    for l in text.lines() {
        if heads(l) {
            headings += 1;
        } else if headings < 2 || l.trim().is_empty() || !out.contains(&l) {
            out.push(l);
        }
    }
    let left = out.join("\n").trim().to_string();
    if left.is_empty() { NO_ANSWER.to_string() } else { left }
}
