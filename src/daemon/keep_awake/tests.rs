use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use super::{config, needs_awake, Hold, KeepAwake, RELEASE_DELAY};
use crate::daemon::task::TaskStatus;

#[derive(Default)]
struct Counts {
    spawned: AtomicUsize,
    released: AtomicUsize,
}

impl Counts {
    fn live(&self) -> usize {
        self.spawned.load(Ordering::SeqCst) - self.released.load(Ordering::SeqCst)
    }
}

struct FakeHold(Arc<Counts>);

impl Drop for FakeHold {
    fn drop(&mut self) {
        self.0.released.fetch_add(1, Ordering::SeqCst);
    }
}

fn fake_keeper(enabled: bool) -> (KeepAwake, Arc<Counts>) {
    let counts = Arc::new(Counts::default());
    let spawner_counts = Arc::clone(&counts);
    let spawn = move || -> Option<Hold> {
        spawner_counts.spawned.fetch_add(1, Ordering::SeqCst);
        Some(Box::new(FakeHold(Arc::clone(&spawner_counts))))
    };
    (KeepAwake::with_spawner(enabled, Box::new(spawn)), counts)
}

#[test]
fn only_a_running_turn_needs_the_mac_awake() {
    let idle = [
        TaskStatus::Queued,
        TaskStatus::Waiting,
        TaskStatus::Blocked,
        TaskStatus::Interrupted,
        TaskStatus::Done,
    ];
    assert!(!needs_awake(&[] as &[TaskStatus]));
    assert!(!needs_awake(&idle));
    assert!(needs_awake(&[TaskStatus::Waiting, TaskStatus::Running]));
}

#[test]
fn holds_one_process_however_many_syncs_need_it() {
    let (mut keeper, counts) = fake_keeper(true);
    let now = Instant::now();
    keeper.sync(true, now);
    keeper.sync(true, now + Duration::from_secs(1));
    keeper.sync(true, now + Duration::from_secs(2));
    assert_eq!(counts.spawned.load(Ordering::SeqCst), 1);
    assert_eq!(counts.live(), 1);
}

#[test]
fn releases_only_after_the_delay_without_demand() {
    let (mut keeper, counts) = fake_keeper(true);
    let now = Instant::now();
    keeper.sync(true, now);
    keeper.sync(false, now);
    keeper.sync(false, now + RELEASE_DELAY - Duration::from_secs(1));
    assert_eq!(counts.live(), 1);
    keeper.sync(false, now + RELEASE_DELAY);
    assert_eq!(counts.live(), 0);
}

#[test]
fn a_turn_inside_the_delay_keeps_the_same_process() {
    let (mut keeper, counts) = fake_keeper(true);
    let now = Instant::now();
    keeper.sync(true, now);
    keeper.sync(false, now);
    keeper.sync(true, now + Duration::from_secs(30));
    keeper.sync(false, now + Duration::from_secs(31));
    keeper.sync(false, now + RELEASE_DELAY + Duration::from_secs(1));
    assert_eq!(counts.live(), 1, "the delay restarts after the last turn");
    keeper.sync(false, now + RELEASE_DELAY + Duration::from_secs(31));
    assert_eq!(counts.live(), 0);
    assert_eq!(counts.spawned.load(Ordering::SeqCst), 1);
}

#[test]
fn disabled_never_spawns_and_turning_off_releases_at_once() {
    let (mut keeper, counts) = fake_keeper(false);
    let now = Instant::now();
    keeper.sync(true, now);
    assert_eq!(counts.spawned.load(Ordering::SeqCst), 0);

    keeper.set_enabled(true);
    keeper.sync(true, now);
    assert_eq!(counts.live(), 1);
    keeper.set_enabled(false);
    assert_eq!(counts.live(), 0);
}

#[test]
fn release_drops_the_hold_for_shutdown() {
    let (mut keeper, counts) = fake_keeper(true);
    keeper.sync(true, Instant::now());
    keeper.release();
    assert_eq!(counts.live(), 0);
}

#[test]
fn a_failed_spawn_is_not_retried_until_the_hold_is_released() {
    let attempts = Arc::new(AtomicUsize::new(0));
    let counter = Arc::clone(&attempts);
    let spawn = move || -> Option<Hold> {
        counter.fetch_add(1, Ordering::SeqCst);
        None
    };
    let mut keeper = KeepAwake::with_spawner(true, Box::new(spawn));
    let now = Instant::now();
    keeper.sync(true, now);
    keeper.sync(true, now + Duration::from_secs(1));
    assert_eq!(attempts.load(Ordering::SeqCst), 1);
    keeper.sync(false, now + Duration::from_secs(2));
    keeper.sync(false, now + RELEASE_DELAY + Duration::from_secs(2));
    keeper.sync(true, now + RELEASE_DELAY + Duration::from_secs(3));
    assert_eq!(attempts.load(Ordering::SeqCst), 2);
}

#[test]
fn the_setting_round_trips_and_keeps_other_keys() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("config.yaml");
    assert!(!config::load_from(&path));

    std::fs::write(&path, "history:\n  retention_days: 15\n").unwrap();
    config::save_to(&path, true).unwrap();
    assert!(config::load_from(&path));
    config::save_to(&path, false).unwrap();
    assert!(!config::load_from(&path));
    let raw = std::fs::read_to_string(&path).unwrap();
    assert!(raw.contains("retention_days: 15"), "{raw}");
}
