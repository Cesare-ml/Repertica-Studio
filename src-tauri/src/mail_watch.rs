//! Automatic mail synchronisation: while the application is open, every account's inbox is checked in the
//! background, the unread counter is kept up to date and new mail is reported to the interface (which
//! shows the badge in the menu and, if enabled, a system notification).
//!
//! Only the inbox is checked: the first check of a mailbox just
//! records where the mailbox stands, so opening the application never floods the desktop with
//! notifications for mail that was already there.
use crate::business_mail::{accounts, inbox_snapshot, sender_name, MailAccount};
use crate::db::Database;
use serde::Serialize;
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager};

/// Seconds between two checks.
pub const POLL_SECONDS: u64 = 60;
const FIRST_CHECK_SECONDS: u64 = 4;

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct FreshMail {
    pub account_id: String,
    pub account_email: String,
    pub uid: u32,
    pub sender: String,
    pub subject: String,
}
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct AccountSync {
    pub account_id: String,
    pub email: String,
    #[serde(skip_serializing)]
    account_version: String,
    pub unread: u32,
    pub exists: u32,
    pub uid_validity: u32,
    pub uid_next: u32,
    /// The last check of this account failed (the previous figures are kept).
    pub error: bool,
}
#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct SyncState {
    pub unread_total: u32,
    pub accounts: Vec<AccountSync>,
    pub checked_at: Option<String>,
    /// Mail that arrived since the previous check (newest first); empty on the first check.
    pub fresh: Vec<FreshMail>,
}

#[derive(Default)]
struct Inner {
    state: SyncState,
    /// `(UIDVALIDITY, UIDNEXT)` per account and configuration version.
    baselines: HashMap<(String, String), (u32, u32)>,
}

#[derive(Default)]
struct PollRequests {
    running: bool,
    pending: bool,
}

impl PollRequests {
    fn start(&mut self) -> bool {
        if self.running {
            self.pending = true;
            return false;
        }
        self.running = true;
        true
    }

    fn take_followup(&mut self) -> bool {
        self.running = std::mem::take(&mut self.pending);
        self.running
    }
}
#[derive(Default)]
pub struct MailWatch { inner: Mutex<Inner>, polling: Mutex<PollRequests> }

fn same_version(row: &AccountSync, account: &MailAccount) -> bool {
    row.account_id == account.id && row.account_version == account.updated_at
}

/// Merge one account's result into the figures: a failed check keeps the previous numbers of that account.
fn merge(previous: &[AccountSync], account: &MailAccount, checked: Result<AccountSync, ()>) -> AccountSync {
    match checked {
        Ok(fresh) => fresh,
        Err(()) => {
            let mut kept = previous.iter().find(|row| same_version(row, account)).cloned().unwrap_or(AccountSync {
                account_id: account.id.clone(), email: account.email.clone(),
                account_version: account.updated_at.clone(), ..Default::default()
            });
            kept.error = true;
            kept
        }
    }
}
fn total(accounts: &[AccountSync]) -> u32 { accounts.iter().map(|a| a.unread).sum() }

/// A manual check during a poll requests one follow-up, so read-state changes are not lost.
pub fn poll(app: &AppHandle) -> SyncState {
    let watch = app.state::<MailWatch>();
    if !watch.polling.lock().expect("mail poll").start() {
        return snapshot(&watch);
    }
    loop {
        let state = poll_accounts(app, &watch);
        if !watch.polling.lock().expect("mail poll").take_followup() {
            return state;
        }
    }
}

fn poll_accounts(app: &AppHandle, watch: &MailWatch) -> SyncState {
    let database = app.state::<Database>();
    let Ok(list) = accounts(&database) else { return snapshot(watch) };
    let (previous, baselines) = {
        let inner = watch.inner.lock().expect("mail watch state");
        (inner.state.accounts.clone(), inner.baselines.clone())
    };
    let mut next_baselines = HashMap::new();
    let mut rows = Vec::new();
    let mut fresh = Vec::new();
    for account in &list {
        let key = (account.id.clone(), account.updated_at.clone());
        let baseline = baselines.get(&key).copied();
        let checked = inbox_snapshot(account, baseline).map(|snap| {
            next_baselines.insert(key.clone(), (snap.uid_validity, snap.uid_next));
            for message in &snap.fresh {
                fresh.push(FreshMail {
                    account_id: account.id.clone(), account_email: account.email.clone(), uid: message.uid,
                    sender: sender_name(&message.from), subject: message.subject.clone(),
                });
            }
            AccountSync {
                account_id: account.id.clone(), email: account.email.clone(), unread: snap.unseen, exists: snap.exists,
                account_version: account.updated_at.clone(), uid_validity: snap.uid_validity, uid_next: snap.uid_next, error: false,
            }
        }).map_err(|_| ());
        if checked.is_err() {
            // Keep the old baseline so mail that arrives during an outage is still reported afterwards.
            if let Some(old) = baseline { next_baselines.insert(key, old); }
        }
        rows.push(merge(&previous, account, checked));
    }
    // A provider can take seconds to answer. Discard its result if the account changed or was removed.
    let Ok(current) = accounts(&database) else { return snapshot(watch) };
    rows.retain(|row| current.iter().any(|account| same_version(row, account)));
    next_baselines.retain(|(id, version), _| {
        current.iter().any(|account| &account.id == id && &account.updated_at == version)
    });
    fresh.retain(|message| rows.iter().any(|row| row.account_id == message.account_id));
    let state = SyncState { unread_total: total(&rows), accounts: rows, checked_at: Some(chrono::Utc::now().to_rfc3339()), fresh };
    {
        let mut inner = watch.inner.lock().expect("mail watch state");
        inner.baselines = next_baselines;
        // The mail reported as fresh is not kept: it is delivered once, with this event.
        inner.state = SyncState { fresh: vec![], ..state.clone() };
    }
    let _ = app.emit("mail-status", &state);
    state
}
fn snapshot(watch: &MailWatch) -> SyncState { watch.inner.lock().expect("mail watch state").state.clone() }

/// Background timer: first check shortly after start, then every minute.
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(FIRST_CHECK_SECONDS));
        loop {
            let has_accounts = accounts(&app.state::<Database>()).map(|list| !list.is_empty()).unwrap_or(false);
            if has_accounts { poll(&app); }
            std::thread::sleep(Duration::from_secs(POLL_SECONDS));
        }
    });
}

/// Last known figures (what the menu badge shows before the next event arrives).
#[tauri::command]
pub fn mail_sync_state(watch: tauri::State<'_, MailWatch>) -> SyncState { snapshot(&watch) }

/// Check right now, for example after reading a message or changing the accounts.
#[tauri::command]
pub async fn mail_sync_now(app: AppHandle) -> Result<SyncState, String> {
    tauri::async_runtime::spawn_blocking(move || poll(&app)).await.map_err(|_| "Controllo della posta non riuscito".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: &str) -> MailAccount {
        MailAccount {
            id: id.into(), email: format!("{id}@example.test"), display_name: String::new(), imap_host: "imap.example.test".into(), imap_port: 993,
            imap_username: String::new(), smtp_host: String::new(), smtp_port: 465, smtp_username: String::new(), sent_folder: String::new(),
            signature: String::new(), created_at: String::new(), updated_at: String::new(),
        }
    }

    #[test]
    fn overlapping_checks_request_one_followup() {
        let mut requests = PollRequests::default();
        assert!(requests.start());
        assert!(!requests.start());
        assert!(!requests.start());
        assert!(requests.take_followup());
        assert!(!requests.take_followup());
        assert!(requests.start());
    }

    #[test]
    fn a_changed_account_does_not_inherit_the_previous_unread_count() {
        let previous = [AccountSync { account_id: "a".into(), unread: 11, ..Default::default() }];
        let mut current = account("a");
        current.updated_at = "new settings".into();
        assert_eq!(merge(&previous, &current, Err(())).unread, 0);
    }
    #[test]
    fn a_failed_check_keeps_the_previous_figures_and_flags_the_error() {
        let before = vec![AccountSync { account_id: "a".into(), email: "a@example.test".into(), unread: 4, exists: 40, ..Default::default() }];
        let kept = merge(&before, &account("a"), Err(()));
        assert_eq!((kept.unread, kept.exists, kept.error), (4, 40, true));
        let unknown = merge(&before, &account("b"), Err(()));
        assert_eq!((unknown.unread, unknown.error, unknown.email.as_str()), (0, true, "b@example.test"));
        let fine = merge(&before, &account("a"), Ok(AccountSync { account_id: "a".into(), unread: 1, ..Default::default() }));
        assert_eq!((fine.unread, fine.error), (1, false));
    }
    #[test]
    fn the_badge_counts_unread_mail_of_every_account() {
        let rows = vec![AccountSync { unread: 3, ..Default::default() }, AccountSync { unread: 2, error: true, ..Default::default() }];
        assert_eq!(total(&rows), 5);
        assert_eq!(total(&[]), 0);
    }
    #[test]
    fn the_timer_is_every_minute_and_the_first_check_is_prompt() {
        assert_eq!(POLL_SECONDS, 60);
        assert!(FIRST_CHECK_SECONDS < 10);
    }
}
