//! Out of memory, what a session started goes before the brain (R1227-8).
//!
//! Sessions' shells and harnesses run in the brain's own cgroup, and a child inherits its parent's
//! `oom_score_adj`. With equal scores the kernel takes the biggest process: with a few GB of sessions in
//! memory, that is the brain, not the runaway build beside it. Raising a score needs no privilege.

/// Added to the brain's own score for what it starts, in thousandths of the memory it may use: 400 outweighs a brain
/// 40 % of that size. On top of the brain's, never a fixed number: a brain that itself runs at 600 (a gate's unit) would
/// have been taken before a child at 500.
const CHILD_MORE: i32 = 400;

/// Marks a process the brain just spawned (and all it will start) as the one to kill first. From the parent,
/// right after the spawn: a `pre_exec` hook would make every spawn a full fork of the brain. No-op off Linux.
pub fn first_to_go(pid: Option<u32>) {
    let own = std::fs::read_to_string("/proc/self/oom_score_adj").ok().and_then(|s| s.trim().parse::<i32>().ok());
    if let (Some(pid), Some(own)) = (pid, own) {
        let _ = std::fs::write(format!("/proc/{pid}/oom_score_adj"), (own + CHILD_MORE).min(1000).to_string());
    }
}

/// For the tests' shells: the mark comes from the parent just after the spawn, and on a busy machine that is later than
/// any fixed pause. Waits until the shell's own score differs from its parent's, 10 s at most (then the test is red).
#[cfg(all(test, target_os = "linux"))]
pub const WAIT_MARKED: &str = "n=0; while [ $n -lt 200 ] && [ \"$(cat /proc/$$/oom_score_adj)\" = \"$(cat /proc/$PPID/oom_score_adj)\" ]; do sleep 0.05; n=$((n+1)); done";
