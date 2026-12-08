use super::{ImapFailure, MAX_MIME_HEADER_BYTES};
use base64::{engine::general_purpose::{STANDARD, STANDARD_NO_PAD}, Engine};
use imap::Session;
use imap_proto::{AttributeValue, ContentEncoding, MessageSection, Response, SectionPath};
use std::{
    fs,
    io::{self, Read, Write},
    path::Path,
};

const CHUNK_BYTES: u32 = 256 * 1024;
const INVALID: &str = "mail_attachment_invalid";
const MISSING: &str = "mail_attachment_missing";
const DESTINATION: &str = "mail_attachment_destination";

pub(super) fn write_error(error: io::Error) -> ImapFailure {
    let message = if error.kind() == io::ErrorKind::AlreadyExists {
        "mail_attachment_exists".to_string()
    } else {
        crate::util::friendly(error)
    };
    ImapFailure::Local(message)
}

/// Publish the file only after the whole attachment has arrived and decoded successfully.
pub(super) fn write_attachment(
    archive_directory: &Path,
    destination: &Path,
    write: impl FnOnce(&mut dyn Write) -> Result<(), ImapFailure>,
) -> Result<String, ImapFailure> {
    if !destination.is_absolute() {
        return Err(DESTINATION.to_string().into());
    }
    let name = destination.file_name().ok_or_else(|| DESTINATION.to_string())?;
    let parent = fs::canonicalize(destination.parent().ok_or_else(|| DESTINATION.to_string())?)
        .map_err(write_error)?;
    let archive = fs::canonicalize(archive_directory).map_err(write_error)?;
    if !parent.is_dir() || parent.starts_with(archive) {
        return Err(DESTINATION.to_string().into());
    }
    let target = parent.join(name);
    match fs::symlink_metadata(&target) {
        Ok(_) => return Err("mail_attachment_exists".to_string().into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(write_error(error)),
    }
    let mut temporary = tempfile::Builder::new().prefix(".repertica-mail-").tempfile_in(&parent).map_err(write_error)?;
    write(temporary.as_file_mut())?;
    temporary.as_file().sync_all().map_err(write_error)?;
    temporary.persist_noclobber(&target).map_err(|error| write_error(error.error))?;
    Ok(crate::util::display_path(&target))
}

struct FetchSection {
    name: String,
    path: SectionPath,
}

impl FetchSection {
    fn body(number: &[u32]) -> Self {
        if number.is_empty() {
            Self { name: "TEXT".into(), path: SectionPath::Full(MessageSection::Text) }
        } else {
            Self { name: Self::part_name(number), path: SectionPath::Part(number.to_vec(), None) }
        }
    }

    fn header(number: &[u32]) -> Self {
        if number.is_empty() {
            Self { name: "HEADER".into(), path: SectionPath::Full(MessageSection::Header) }
        } else {
            Self {
                name: format!("{}.MIME", Self::part_name(number)),
                path: SectionPath::Part(number.to_vec(), Some(MessageSection::Mime)),
            }
        }
    }

    fn part_name(number: &[u32]) -> String {
        number.iter().map(u32::to_string).collect::<Vec<_>>().join(".")
    }

    fn read<T: Read + Write>(
        &self, session: &mut Session<T>, uid: u32, offset: u32, limit: u32,
    ) -> Result<Vec<u8>, ImapFailure> {
        let response = session.run_command_and_read_response(
            format!("UID FETCH {uid} (UID BODY.PEEK[{}]<{offset}.{limit}>)", self.name),
        )?;
        let mut bytes = response.as_slice();
        while !bytes.is_empty() {
            let (rest, response) = imap_proto::parse_response(bytes).map_err(|_| ImapFailure::Rejected)?;
            bytes = rest;
            if let Response::Fetch(_, attrs) = response {
                if !attrs.iter().any(|attr| matches!(attr, AttributeValue::Uid(found) if *found == uid)) {
                    continue;
                }
                for attr in attrs {
                    if let AttributeValue::BodySection { section: Some(section), index, data } = attr {
                        if section == self.path {
                            let data = data.ok_or_else(|| MISSING.to_string())?;
                            if index != Some(offset) || data.len() > limit as usize {
                                return Err(INVALID.to_string().into());
                            }
                            return Ok(data.to_vec());
                        }
                    }
                }
            }
        }
        Err(MISSING.to_string().into())
    }
}

enum Decoder {
    Raw,
    Base64 { pending: Vec<u8>, padded: bool },
    QuotedPrintable { escape: Vec<u8> },
}

impl Decoder {
    fn for_encoding(encoding: Option<&ContentEncoding<'_>>) -> Result<Self, ImapFailure> {
        match encoding {
            None | Some(ContentEncoding::SevenBit | ContentEncoding::EightBit | ContentEncoding::Binary) => Ok(Self::Raw),
            Some(ContentEncoding::Base64) => Ok(Self::Base64 { pending: Vec::new(), padded: false }),
            Some(ContentEncoding::QuotedPrintable) => Ok(Self::QuotedPrintable { escape: Vec::new() }),
            Some(ContentEncoding::Other(_)) => Err("mail_attachment_encoding".to_string().into()),
        }
    }

    fn write(&mut self, data: &[u8], output: &mut dyn Write) -> Result<(), ImapFailure> {
        match self {
            Decoder::Raw => output.write_all(data).map_err(write_error),
            Decoder::Base64 { pending, padded } => {
                pending.extend(data.iter().copied().filter(|byte| !byte.is_ascii_whitespace()));
                if *padded && !pending.is_empty() {
                    return Err(INVALID.to_string().into());
                }
                let complete = pending.len() / 4 * 4;
                let blocks = &pending[..complete];
                let decoded = STANDARD.decode(blocks).map_err(|_| INVALID.to_string())?;
                *padded |= blocks.ends_with(b"=");
                pending.drain(..complete);
                output.write_all(&decoded).map_err(write_error)
            }
            Decoder::QuotedPrintable { escape } => {
                let mut decoded = Vec::with_capacity(data.len());
                for &byte in data {
                    match escape.as_slice() {
                        [] if byte == b'=' => escape.push(byte),
                        [] => decoded.push(byte),
                        [b'='] if byte == b'\n' => escape.clear(),
                        [b'='] if byte == b'\r' || byte.is_ascii_hexdigit() => escape.push(byte),
                        [b'=', b'\r'] if byte == b'\n' => escape.clear(),
                        [b'=', high] if high.is_ascii_hexdigit() && byte.is_ascii_hexdigit() => {
                            let hi = (*high as char).to_digit(16).unwrap_or_default();
                            let lo = (byte as char).to_digit(16).unwrap_or_default();
                            decoded.push((hi * 16 + lo) as u8);
                            escape.clear();
                        }
                        _ => return Err(INVALID.to_string().into()),
                    }
                }
                output.write_all(&decoded).map_err(write_error)
            }
        }
    }

    fn finish(self, output: &mut dyn Write) -> Result<(), ImapFailure> {
        match self {
            Self::Base64 { pending, padded: false } if !pending.is_empty() => {
                let decoded = STANDARD_NO_PAD.decode(&pending).map_err(|_| INVALID.to_string())?;
                output.write_all(&decoded).map_err(write_error)
            }
            Self::Base64 { pending, .. } | Self::QuotedPrintable { escape: pending } if !pending.is_empty() =>
                Err(INVALID.to_string().into()),
            _ => Ok(()),
        }
    }
}

pub(super) fn fetch_attachment<T: Read + Write>(
    session: &mut Session<T>, uid: u32, number: &[u32], octets: Option<u32>,
    encoding: Option<&ContentEncoding<'_>>, output: &mut dyn Write,
) -> Result<(), ImapFailure> {
    let mut decoder = Decoder::for_encoding(encoding)?;
    // A multipart attachment is a MIME document. Its original content headers are needed to
    // interpret the enclosed boundaries.
    if octets.is_none() {
        let header = FetchSection::header(number).read(session, uid, 0, MAX_MIME_HEADER_BYTES + 1)?;
        if header.len() > MAX_MIME_HEADER_BYTES as usize || !header.ends_with(b"\r\n\r\n") {
            return Err(INVALID.to_string().into());
        }
        output.write_all(&header).map_err(write_error)?;
    }
    let section = FetchSection::body(number);
    let mut offset = 0u32;
    loop {
        let limit = octets.map_or(CHUNK_BYTES, |size| size.saturating_sub(offset).saturating_add(1).min(CHUNK_BYTES));
        let chunk = section.read(session, uid, offset, limit)?;
        let length = chunk.len() as u32;
        offset = offset.checked_add(length).ok_or_else(|| INVALID.to_string())?;
        if octets.is_some_and(|size| offset > size) {
            return Err(INVALID.to_string().into());
        }
        decoder.write(&chunk, output)?;
        if length < limit {
            if octets.is_some_and(|size| offset != size) {
                return Err(INVALID.to_string().into());
            }
            return decoder.finish(output);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_and_quoted_printable_keep_bytes_across_fetch_boundaries() {
        let mut base64 = Decoder::for_encoding(Some(&ContentEncoding::Base64)).ok().unwrap();
        let mut bytes = Vec::new();
        base64.write(b"SGV \r\n", &mut bytes).ok().unwrap();
        base64.write(b"s bG8=", &mut bytes).ok().unwrap();
        base64.finish(&mut bytes).ok().unwrap();
        assert_eq!(bytes, b"Hello");

        let mut qp = Decoder::for_encoding(Some(&ContentEncoding::QuotedPrintable)).ok().unwrap();
        let mut bytes = Vec::new();
        qp.write(b"Motivo=2", &mut bytes).ok().unwrap();
        qp.write(b"0=\r", &mut bytes).ok().unwrap();
        qp.write(b"\n=C3=A8", &mut bytes).ok().unwrap();
        qp.finish(&mut bytes).ok().unwrap();
        assert_eq!(bytes, "Motivo è".as_bytes());
    }

    #[test]
    fn a_failed_download_leaves_no_output_and_a_completed_one_never_replaces_existing_data() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("archive");
        fs::create_dir(&archive).unwrap();
        let output = dir.path().join("catalogo.pdf");
        let result = write_attachment(&archive, &output, |file| {
            file.write_all(b"partial").map_err(write_error)?;
            Err(ImapFailure::Disconnected)
        });
        assert!(result.is_err());
        assert!(!output.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        write_attachment(&archive, &output, |file| file.write_all(b"complete").map_err(write_error)).ok().unwrap();
        let second = write_attachment(&archive, &output, |file| file.write_all(b"replacement").map_err(write_error));
        assert!(second.is_err());
        assert_eq!(fs::read(output).unwrap(), b"complete");
    }
}
