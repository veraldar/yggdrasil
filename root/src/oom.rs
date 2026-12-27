//! Out of memory, what a session started goes before the brain (R1227-8).
//!
//! Sessions' shells and harnesses run in the brain's own cgroup, and a child inherits its parent's
//! `oom_score_adj`. With equal scores the kernel takes the biggest process: with a few GB of sessions in
//! memory, that is the brain, not the runaway build beside it. Raising a score needs no privilege.

/// Added to a child's badness, in thousandths of the memory it may use: 500 outweighs a brain half that size.
const CHILD_SCORE: &str = "500";

/// Marks a process the brain just spawned (and all it will start) as the one to kill first. From the parent,
/// right after the spawn: a `pre_exec` hook would make every spawn a full fork of the brain. No-op off Linux.
pub fn first_to_go(pid: Option<u32>) {
    if let Some(pid) = pid {
        let _ = std::fs::write(format!("/proc/{pid}/oom_score_adj"), CHILD_SCORE);
    }
}
