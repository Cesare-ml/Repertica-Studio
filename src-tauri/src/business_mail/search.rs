use super::{header_text, message_header, ImapFailure, MailList, MailPageCursor, HEADER_FETCH, MAIL_PAGE_SIZE};
use imap::Session;
use imap_proto::Capability;
use std::{collections::HashSet, io::{Read, Write}};

const QUERY_CHARS: usize = 160;
const UNICODE_UNAVAILABLE: &str = "mail_search_unicode";

fn quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

fn matching_uids<T: Read + Write>(
    session: &mut Session<T>, query: &str, before_uid: Option<u32>,
) -> Result<HashSet<u32>, ImapFailure> {
    let range = match before_uid {
        Some(0 | 1) => return Ok(HashSet::new()),
        Some(uid) => format!("UID 1:{} ", uid - 1),
        None => String::new(),
    };
    if query.is_ascii() {
        let value = quoted(query);
        let keys = format!("{range}OR FROM {value} SUBJECT {value}");
        let utf8 = session.uid_search(format!("CHARSET UTF-8 {keys}"));
        return Ok(match utf8 {
            Err(imap::Error::Bad(_) | imap::Error::No(_)) => session.uid_search(keys)?,
            result => result?,
        });
    }

    let capabilities = session.capabilities()?;
    let literal = capabilities.iter().any(|capability| {
        matches!(capability, Capability::Atom(name) if name.eq_ignore_ascii_case("LITERAL+") || name.eq_ignore_ascii_case("LITERAL-"))
    });
    if !literal {
        return Err(UNICODE_UNAVAILABLE.to_string().into());
    }
    // UTF-8 search terms use counted literals here because IMAP4rev1 quoted strings are ASCII.
    // Both extensions can send these terms without waiting for a continuation.
    let value = format!("{{{}+}}\r\n{query}", query.len());
    match session.uid_search(format!("CHARSET UTF-8 {range}OR FROM {value} SUBJECT {value}")) {
        Err(imap::Error::Bad(_) | imap::Error::No(_)) => Err(UNICODE_UNAVAILABLE.to_string().into()),
        result => Ok(result?),
    }
}

pub(super) fn page<T: Read + Write>(
    session: &mut Session<T>, folder: &str, query: &str, cursor: Option<&MailPageCursor>,
) -> Result<MailList, ImapFailure> {
    let query = query.trim();
    if query.is_empty() || !header_text(query, QUERY_CHARS) {
        return Err("mail_search_query".to_string().into());
    }
    let mailbox = session.examine(folder)?;
    let validity = mailbox.uid_validity.filter(|value| *value != 0).ok_or(ImapFailure::Rejected)?;
    if cursor.is_some_and(|cursor| cursor.uid_validity != validity || cursor.before_uid == 0) {
        return Err("mail_history_changed".to_string().into());
    }
    let before_uid = cursor.map(|cursor| cursor.before_uid);
    let mut ids: Vec<_> = matching_uids(session, query, before_uid)?.into_iter()
        .filter(|uid| *uid != 0 && before_uid.is_none_or(|before| *uid < before))
        .collect();
    let mut listing = MailList {
        folder: folder.to_string(),
        uid_validity: validity,
        exists: u32::try_from(ids.len()).unwrap_or(u32::MAX),
        has_older: ids.len() > MAIL_PAGE_SIZE as usize,
        items: Vec::new(),
    };
    if ids.is_empty() {
        return Ok(listing);
    }
    if listing.has_older {
        ids.select_nth_unstable_by(MAIL_PAGE_SIZE as usize, |a, b| b.cmp(a));
        ids.truncate(MAIL_PAGE_SIZE as usize);
    }
    let sequence = ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let messages = session.uid_fetch(sequence, HEADER_FETCH)?;
    listing.items = messages.iter()
        .filter(|item| item.uid.is_some_and(|uid| ids.contains(&uid)))
        .filter_map(|item| message_header(item, folder, validity)).collect();
    listing.items.sort_unstable_by(|a, b| b.uid.cmp(&a.uid));
    listing.items.dedup_by_key(|item| item.uid);
    if listing.items.is_empty() && listing.has_older {
        return Err("mail_history_changed".to_string().into());
    }
    Ok(listing)
}
