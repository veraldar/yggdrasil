//! Run gate (coordinator ≤5s law, item 3i). One per session. Owner messages run first, in
//! arrival order; auto turns (`info.meta.auto`) wait while any owner or session turn is
//! queued or running, and N pending autos coalesce into ONE turn (the turn snapshots the
//! whole stored history, so every stored auto message is answered by it).
//! R1225-25 (12-24 13:14:35/13:14:44): a session's send (`meta.from`: a lead, a peer root, a script) ran in
//! the owner's class, first come first served — the Skin app-map lead's message, 9 s earlier, ran before the
//! owner's question. It is its own class now: it waits while any owner message is queued or running.
//! R0102-21 (01-01 16:40): an owner message waited 599 s behind a report turn that had not said a word. A machine's turn
//! that has neither said nor done anything gives the slot back (`owner_queued`, `again`) and runs after the owner's.
use std::sync::{Arc, Mutex};

use serde_json::Value;
use tokio::sync::{Notify, OwnedMutexGuard, oneshot};

pub type TurnResult = Result<Value, String>;

/// What a run that gave its slot to the owner's message ends with (`RunGate::again` takes it up).
pub const GAVE_WAY: &str = "gave way to the owner's message";

#[derive(Default)]
pub struct RunGate {
    lock: Arc<tokio::sync::Mutex<()>>,
    state: Mutex<State>,
    notify: Notify,
    /// a ticket was taken (`others_waiting`)
    arrived: Notify,
}

/// Who a turn is for: the owner's own message, a session's send (`meta.from`), or an automation's report.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Class {
    Owner,
    Session,
    Auto,
}

#[derive(Default)]
struct State {
    /// owner turns queued or running
    owners: usize,
    /// R1225-25: session sends queued or running
    sessions: usize,
    /// Some = an auto leader is waiting for its slot; followers park their senders here.
    autos: Option<Autos>,
    /// the number of the newest auto leader
    leaders: u64,
    /// tickets alive, both classes: the running turn's and every one waiting behind it
    tickets: usize,
}

struct Autos {
    leader: u64,
    /// the leader's own sender: it is parked too when a turn that gave way leads again before it (`again`)
    own: oneshot::Sender<TurnResult>,
    parked: Vec<oneshot::Sender<TurnResult>>,
}

/// Counted at post time (synchronously) so a queued owner turn is visible at once.
pub struct Ticket {
    gate: Arc<RunGate>,
    class: Class,
}

impl Drop for Ticket {
    fn drop(&mut self) {
        let mut s = self.gate.state.lock().unwrap();
        s.tickets -= 1;
        match self.class {
            Class::Owner => s.owners -= 1,
            Class::Session => s.sessions -= 1,
            Class::Auto => return,
        }
        drop(s);
        self.gate.notify.notify_waiters();
    }
}

/// Holds the run slot; `finish` hands the result to coalesced followers.
pub struct Permit {
    _guard: OwnedMutexGuard<()>,
    followers: Vec<oneshot::Sender<TurnResult>>,
}

impl Permit {
    pub fn finish(&mut self, r: &TurnResult) {
        for f in self.followers.drain(..) {
            let _ = f.send(r.clone());
        }
    }
}

pub enum Admit {
    Go(Permit),
    /// Folded into another auto turn; await its result.
    Coalesced(oneshot::Receiver<TurnResult>),
}

impl State {
    /// A new auto leader, with the senders parked at it.
    fn lead(&mut self, own: oneshot::Sender<TurnResult>, parked: Vec<oneshot::Sender<TurnResult>>) -> u64 {
        self.leaders += 1;
        self.autos = Some(Autos { leader: self.leaders, own, parked });
        self.leaders
    }
}

impl RunGate {
    pub fn ticket(self: &Arc<Self>, auto: bool) -> Ticket {
        self.ticket_as(if auto { Class::Auto } else { Class::Owner })
    }

    pub fn ticket_as(self: &Arc<Self>, class: Class) -> Ticket {
        {
            let mut s = self.state.lock().unwrap();
            s.tickets += 1;
            match class {
                Class::Owner => s.owners += 1,
                Class::Session => s.sessions += 1,
                Class::Auto => {}
            }
        }
        self.arrived.notify_waiters();
        Ticket { gate: self.clone(), class }
    }

    /// Resolves once a turn other than the running one holds a ticket: a message sent to this
    /// session while it runs (main.rs ends a harness turn that has answered and only waits on
    /// its own background work — harness.rs `drive`).
    pub async fn others_waiting(&self) {
        loop {
            let arrived = self.arrived.notified();
            tokio::pin!(arrived);
            arrived.as_mut().enable();
            if self.state.lock().unwrap().tickets > 1 {
                return;
            }
            arrived.await;
        }
    }

    /// R1225-24: resolves once a non-auto turn (an owner message, or a session's send to this door) waits behind
    /// the running one, of class `running` — its own ticket is still counted while its roll-up runs after the reply.
    pub async fn owner_waiting(&self, running: Class) {
        let base = usize::from(running != Class::Auto);
        loop {
            let arrived = self.arrived.notified();
            tokio::pin!(arrived);
            arrived.as_mut().enable();
            if self.non_auto() > base {
                return;
            }
            arrived.await;
        }
    }

    /// R0102-21: resolves while an owner message waits behind the running turn, which is not the owner's.
    pub async fn owner_queued(&self) {
        loop {
            let arrived = self.arrived.notified();
            tokio::pin!(arrived);
            arrived.as_mut().enable();
            if self.state.lock().unwrap().owners > 0 {
                return;
            }
            arrived.await;
        }
    }

    /// A turn of any class is queued or running (a turn counts from the moment it is sent).
    pub fn busy(&self) -> bool {
        self.state.lock().unwrap().tickets > 0
    }

    /// Owner and session turns queued or running.
    fn non_auto(&self) -> usize {
        let s = self.state.lock().unwrap();
        s.owners + s.sessions
    }

    /// An owner or a session turn is queued or running: an auto turn waits.
    fn others_first(&self) -> bool {
        self.non_auto() > 0
    }

    pub async fn admit(self: &Arc<Self>, t: &Ticket) -> Admit {
        match t.class {
            Class::Owner => return Admit::Go(Permit { _guard: self.lock.clone().lock_owned().await, followers: vec![] }),
            // R1225-25: a session's send waits while any owner message is queued or running
            Class::Session => loop {
                let notified = self.notify.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                if self.state.lock().unwrap().owners > 0 {
                    notified.await;
                    continue;
                }
                let guard = self.lock.clone().lock_owned().await;
                if self.state.lock().unwrap().owners > 0 {
                    continue; // an owner slipped in while we queued for the lock: let it go first
                }
                return Admit::Go(Permit { _guard: guard, followers: vec![] });
            },
            Class::Auto => {}
        }
        let (tx, rx) = oneshot::channel();
        let me = {
            let mut s = self.state.lock().unwrap();
            if let Some(a) = s.autos.as_mut() {
                a.parked.push(tx);
                return Admit::Coalesced(rx);
            }
            s.lead(tx, vec![])
        };
        self.lead(me, rx).await
    }

    /// The slot of a turn that gave way goes back; the same turn is admitted again once the owner's are done. Its
    /// followers stay with it. Reports that came meanwhile join it: it reads the whole stored history when it runs, so
    /// a turn of their own would tell them a second time.
    pub async fn again(self: &Arc<Self>, t: &Ticket, permit: Permit) -> Admit {
        if t.class != Class::Auto {
            drop(permit);
            return self.admit(t).await;
        }
        let Permit { _guard, mut followers } = permit;
        let (tx, rx) = oneshot::channel();
        let me = {
            let mut s = self.state.lock().unwrap();
            if let Some(a) = s.autos.take() {
                followers.push(a.own);
                followers.extend(a.parked);
            }
            s.lead(tx, followers)
        };
        drop(_guard);
        self.lead(me, rx).await
    }

    /// The auto leader `me` waits for its slot; `rx` is answered when another turn took its place.
    async fn lead(self: &Arc<Self>, me: u64, rx: oneshot::Receiver<TurnResult>) -> Admit {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.others_first() {
                notified.await;
                continue;
            }
            let guard = self.lock.clone().lock_owned().await;
            if self.others_first() {
                continue; // an owner or a session slipped in while we queued for the lock: let it go first
            }
            let mut s = self.state.lock().unwrap();
            if s.autos.as_ref().is_none_or(|a| a.leader != me) {
                return Admit::Coalesced(rx);
            }
            let followers = s.autos.take().map(|a| a.parked).unwrap_or_default();
            return Admit::Go(Permit { _guard: guard, followers });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::Duration;

    /// A message sent while a turn runs is what ends a harness turn that has answered and only
    /// waits on its own background work (main.rs harness_loop).
    #[tokio::test]
    async fn others_waiting_wakes_when_a_second_ticket_is_taken() {
        let g: Arc<RunGate> = Arc::default();
        let running = g.ticket(false);
        assert!(tokio::time::timeout(Duration::from_millis(100), g.others_waiting()).await.is_err(), "alone: nobody waits");
        let g2 = g.clone();
        let waiter = tokio::spawn(async move { g2.others_waiting().await });
        tokio::time::sleep(Duration::from_millis(20)).await;
        let queued = g.ticket(false);
        tokio::time::timeout(Duration::from_secs(1), waiter).await.expect("a queued owner message wakes it").unwrap();
        drop(queued);
        assert!(tokio::time::timeout(Duration::from_millis(100), g.others_waiting()).await.is_err(), "gone again");
        let auto = g.ticket(true); // a report waking the session counts too
        tokio::time::timeout(Duration::from_secs(1), g.others_waiting()).await.expect("an auto turn waits as well");
        drop((auto, running));
    }

    /// Runs one "turn" through the gate; returns the order log entry.
    async fn turn(g: Arc<RunGate>, t: Ticket, name: &'static str, log: Arc<Mutex<Vec<&'static str>>>, ms: u64) -> TurnResult {
        match g.admit(&t).await {
            Admit::Go(mut p) => {
                log.lock().unwrap().push(name);
                tokio::time::sleep(Duration::from_millis(ms)).await;
                let r = Ok(json!({ "by": name }));
                p.finish(&r);
                r
            }
            Admit::Coalesced(rx) => rx.await.unwrap_or(Err("dropped".into())),
        }
    }

    #[tokio::test]
    async fn owner_runs_before_queued_auto() {
        let g = Arc::new(RunGate::default());
        let log = Arc::new(Mutex::new(vec![]));
        let t1 = g.ticket(false);
        let h1 = tokio::spawn(turn(g.clone(), t1, "owner1", log.clone(), 80));
        tokio::time::sleep(Duration::from_millis(10)).await;
        let ta = g.ticket(true);
        let ha = tokio::spawn(turn(g.clone(), ta, "auto", log.clone(), 10));
        tokio::time::sleep(Duration::from_millis(10)).await;
        let t2 = g.ticket(false); // arrives AFTER the auto, must still go first
        let h2 = tokio::spawn(turn(g.clone(), t2, "owner2", log.clone(), 10));
        for h in [h1, ha, h2] {
            h.await.unwrap().unwrap();
        }
        assert_eq!(*log.lock().unwrap(), vec!["owner1", "owner2", "auto"]);
    }

    #[tokio::test]
    async fn pending_autos_coalesce_to_one_turn() {
        let g = Arc::new(RunGate::default());
        let log = Arc::new(Mutex::new(vec![]));
        let t1 = g.ticket(false);
        let h1 = tokio::spawn(turn(g.clone(), t1, "owner", log.clone(), 80));
        tokio::time::sleep(Duration::from_millis(10)).await;
        let mut hs = vec![];
        for _ in 0..4 {
            let t = g.ticket(true);
            hs.push(tokio::spawn(turn(g.clone(), t, "auto", log.clone(), 10)));
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        h1.await.unwrap().unwrap();
        for h in hs {
            assert_eq!(h.await.unwrap().unwrap()["by"], "auto"); // every poster gets the one reply
        }
        assert_eq!(*log.lock().unwrap(), vec!["owner", "auto"]); // 4 autos = ONE run
    }

    #[tokio::test]
    async fn auto_after_idle_runs_alone_and_next_auto_runs_again() {
        let g = Arc::new(RunGate::default());
        let log = Arc::new(Mutex::new(vec![]));
        for _ in 0..2 {
            let t = g.ticket(true);
            turn(g.clone(), t, "auto", log.clone(), 5).await.unwrap();
        }
        assert_eq!(*log.lock().unwrap(), vec!["auto", "auto"]);
    }
}
