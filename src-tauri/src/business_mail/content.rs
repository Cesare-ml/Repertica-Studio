use super::{ImapFailure, MAX_ATTACHMENT_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use imap::Session;
use imap_proto::{BodyContentCommon, BodyStructure, ContentEncoding, MessageSection, SectionPath};
use mailparse::{DispositionType, MailHeaderMap, ParsedMail};
use serde::Serialize;
use std::{io::{Read, Write}, path::Path};

mod download;

const MAX_BODY_BYTES: u32 = 1024 * 1024;
const MAX_MIME_HEADER_BYTES: u32 = 16 * 1024;
const MAX_INLINE_BYTES: u32 = 512 * 1024;
const MAX_INLINE_IMAGES: usize = 6;
const MAX_TEXT_CHARS: usize = 100_000;
const MAX_DEPTH: usize = 16;
const MISSING_MESSAGE: &str = "mail_message_missing";

#[derive(Debug, Serialize)]
pub(super) struct InlineImage {
    content_id: String,
    data_uri: String,
}

#[derive(Debug, Default, Serialize)]
pub(super) struct MessageContent {
    pub body: String,
    html: Option<String>,
    inline_images: Vec<InlineImage>,
    attachment_count: usize,
    attachments: Vec<MailAttachment>,
    preview_limited: bool,
    #[serde(skip)]
    html_only: bool,
}

impl MessageContent {
    fn finish(&mut self) {
        self.attachment_count = self.attachments.len();
        if self.body.trim().is_empty() {
            if let Some(html) = &self.html {
                self.html_only = true;
                self.body = html2text::from_read(html.as_bytes(), 90).unwrap_or_default();
            }
        }
        if let Some((end, _)) = self.body.char_indices().nth(MAX_TEXT_CHARS) {
            self.body.truncate(end);
            self.preview_limited = true;
        }
    }

    pub(super) fn into_plain_preview(self) -> (String, bool, usize, bool) {
        (self.body, self.html_only, self.attachment_count, self.preview_limited)
    }

    fn add_html(&mut self, html: String) {
        if html.len() <= MAX_BODY_BYTES as usize {
            if !html.trim().is_empty() {
                self.html = Some(html);
            }
        } else {
            self.preview_limited = true;
        }
    }
}

struct Part {
    number: Vec<u32>,
    max_bytes: u32,
}

impl Part {
    fn sections(&self) -> (SectionPath, SectionPath) {
        if self.number.is_empty() {
            (SectionPath::Full(MessageSection::Header), SectionPath::Full(MessageSection::Text))
        } else {
            (SectionPath::Part(self.number.clone(), Some(MessageSection::Mime)), SectionPath::Part(self.number.clone(), None))
        }
    }

    fn query(&self) -> String {
        if self.number.is_empty() {
            format!("BODY.PEEK[HEADER]<0.{}> BODY.PEEK[TEXT]<0.{}>", MAX_MIME_HEADER_BYTES + 1, self.max_bytes + 1)
        } else {
            let number = self.number.iter().map(u32::to_string).collect::<Vec<_>>().join(".");
            format!("BODY.PEEK[{number}.MIME]<0.{}> BODY.PEEK[{number}]<0.{}>", MAX_MIME_HEADER_BYTES + 1, self.max_bytes + 1)
        }
    }
}

#[derive(Default)]
struct PreviewParts {
    plain: Option<Part>,
    html: Option<Part>,
    images: Vec<(Part, String)>,
    attachments: Vec<MailAttachment>,
    limited: bool,
}

fn is_attachment(common: &BodyContentCommon<'_>) -> bool {
    common.disposition.as_ref().is_some_and(|disposition| disposition.ty.eq_ignore_ascii_case("attachment"))
}

#[derive(Debug, Serialize)]
struct MailAttachment {
    part: Vec<u32>,
    name: String,
}

fn filename_parameter(params: Option<&Vec<(&str, &str)>>, key: &str) -> Option<String> {
    let pairs = params?;
    let extended_key = format!("{key}*");
    let mut extended = String::new();
    for (name, value) in pairs {
        let name = name.to_ascii_lowercase();
        if name.starts_with(&extended_key) && name.bytes().all(|b| b.is_ascii_alphabetic() || b.is_ascii_digit() || b == b'*') {
            let value = value.chars().filter(|ch| !ch.is_control()).collect::<String>().replace('\\', "\\\\").replace('"', "\\\"");
            extended.push_str(&format!("; {name}=\"{value}\""));
        }
    }
    if !extended.is_empty() {
        if let Some(decoded) = mailparse::parse_content_type(&format!("application/octet-stream{extended}")).params.remove(key) {
            return Some(decoded);
        }
    }
    pairs.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)).map(|(_, value)| value.to_string())
}

fn structured_filename(common: &BodyContentCommon<'_>) -> Option<String> {
    filename_parameter(common.disposition.as_ref().and_then(|disposition| disposition.params.as_ref()), "filename")
        .or_else(|| filename_parameter(common.ty.params.as_ref(), "name"))
}

fn attachment_name(name: Option<&str>, number: &[u32], mime: &str) -> String {
    let clean: String = name.unwrap_or_default().chars()
        .map(|ch| if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
            | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') { '_' } else { ch })
        .collect();
    let clean = clean.trim_matches(|ch: char| ch.is_whitespace() || ch == '.');
    let extension = match mime.to_ascii_lowercase().as_str() {
        "message/rfc822" => Some("eml"),
        "application/pdf" => Some("pdf"),
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/gif" => Some("gif"),
        "image/webp" => Some("webp"),
        "text/plain" => Some("txt"),
        "text/csv" => Some("csv"),
        "application/zip" => Some("zip"),
        _ if mime.starts_with("multipart/") => Some("mime"),
        _ => None,
    };
    if clean.is_empty() {
        let part = number.iter().map(u32::to_string).collect::<Vec<_>>().join("-");
        return format!("attachment-{}.{}", if part.is_empty() { "1" } else { &part }, extension.unwrap_or("bin"));
    }
    let (stem, suffix) = clean.rsplit_once('.').filter(|(_, suffix)| suffix.len() <= 16)
        .map_or((clean, None), |(stem, suffix)| (stem, Some(suffix)));
    let device = stem.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$")
        || matches!(device.strip_prefix("COM").or_else(|| device.strip_prefix("LPT")), Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"));
    let end = stem.char_indices().map(|(index, ch)| index + ch.len_utf8()).take_while(|end| *end <= 180).last().unwrap_or(0);
    let stem = stem[..end].trim_end_matches(|ch: char| ch.is_whitespace() || ch == '.');
    let mut result = if reserved { format!("_{stem}") } else { stem.to_string() };
    if let Some(suffix) = suffix.or(extension) {
        result.push('.');
        result.push_str(suffix);
    }
    result
}

struct AttachmentSource<'a> {
    attachment: MailAttachment,
    mime: String,
    encoding: Option<&'a ContentEncoding<'a>>,
    octets: Option<u32>,
}

fn structured_attachment<'a>(structure: &'a BodyStructure<'a>, number: &[u32]) -> Option<AttachmentSource<'a>> {
    let (common, other, forced) = match structure {
        BodyStructure::Multipart { common, .. } => (common, None, false),
        BodyStructure::Basic { common, other, .. } | BodyStructure::Text { common, other, .. } =>
            (common, Some(other), false),
        BodyStructure::Message { common, other, .. } => (common, Some(other), true),
    };
    let mime = format!("{}/{}", common.ty.ty, common.ty.subtype).to_ascii_lowercase();
    let name = structured_filename(common);
    let marked = is_attachment(common);
    let inline_image = raster_mime(&mime) && other.and_then(|part| part.id).and_then(clean_cid).is_some();
    let inferred_file = name.is_some() || (!mime.starts_with("text/") && !mime.starts_with("multipart/"));
    if !marked && !forced && (inline_image || !inferred_file) {
        return None;
    }
    Some(AttachmentSource {
        attachment: MailAttachment { part: number.to_vec(), name: attachment_name(name.as_deref(), number, &mime) },
        mime,
        encoding: other.map(|part| &part.transfer_encoding),
        octets: other.map(|part| part.octets),
    })
}

fn clean_cid(id: &str) -> Option<String> {
    let id = id.trim().trim_start_matches('<').trim_end_matches('>');
    (!id.is_empty() && id.len() <= 254 && id.is_ascii()
        && !id.bytes().any(|b| b.is_ascii_whitespace() || b.is_ascii_control() || matches!(b, b'<' | b'>')))
        .then(|| id.to_ascii_lowercase())
}

fn preview_parts(structure: &BodyStructure<'_>, number: &mut Vec<u32>, parts: &mut PreviewParts) {
    if number.len() > MAX_DEPTH {
        parts.limited = true;
        return;
    }
    if let Some(source) = structured_attachment(structure, number) {
        parts.attachments.push(source.attachment);
        return;
    }
    match structure {
        BodyStructure::Multipart { bodies, .. } => {
            for (index, child) in bodies.iter().enumerate() {
                number.push(index as u32 + 1);
                preview_parts(child, number, parts);
                number.pop();
            }
        }
        BodyStructure::Text { common, other, .. } => {
            let slot = if common.ty.subtype.eq_ignore_ascii_case("plain") {
                &mut parts.plain
            } else if common.ty.subtype.eq_ignore_ascii_case("html") {
                &mut parts.html
            } else {
                return;
            };
            if slot.is_none() {
                if other.octets <= MAX_BODY_BYTES {
                    *slot = Some(Part { number: number.clone(), max_bytes: MAX_BODY_BYTES });
                } else {
                    parts.limited = true;
                }
            }
        }
        BodyStructure::Basic { common, other, .. }
            if common.ty.ty.eq_ignore_ascii_case("image") && raster_subtype(common.ty.subtype) => {
            if let Some(id) = other.id.and_then(clean_cid) {
                if other.octets <= MAX_INLINE_BYTES && parts.images.len() < MAX_INLINE_IMAGES {
                    parts.images.push((Part { number: number.clone(), max_bytes: MAX_INLINE_BYTES }, id));
                } else {
                    parts.limited = true;
                }
            }
        }
        _ => {}
    }
}

fn fetch_parts<T: Read + Write>(
    session: &mut Session<T>, uid: u32, parts: &[&Part],
) -> Result<Vec<Option<Vec<u8>>>, ImapFailure> {
    if parts.is_empty() {
        return Ok(Vec::new());
    }
    let query = parts.iter().map(|part| part.query()).collect::<Vec<_>>().join(" ");
    let messages = session.uid_fetch(uid.to_string(), format!("(UID {query})"))?;
    let section = |key: &SectionPath| -> Option<&[u8]> {
        messages.iter().filter(|fetch| fetch.uid == Some(uid)).find_map(|fetch| fetch.section(key))
    };
    if !messages.iter().any(|fetch| fetch.uid == Some(uid)) {
        return Err(MISSING_MESSAGE.to_string().into());
    }

    Ok(parts.iter().map(|part| {
        let (header_key, body_key) = part.sections();
        let header = section(&header_key)?;
        let body = section(&body_key)?;
        if header.len() > MAX_MIME_HEADER_BYTES as usize || body.len() > part.max_bytes as usize {
            return None;
        }
        let mut raw = Vec::with_capacity(header.len() + body.len() + 4);
        raw.extend_from_slice(header);
        if !header.ends_with(b"\r\n\r\n") && !header.ends_with(b"\n\n") {
            if !header.ends_with(b"\n") {
                raw.extend_from_slice(b"\r\n");
            }
            raw.extend_from_slice(b"\r\n");
        }
        raw.extend_from_slice(body);
        Some(raw)
    }).collect())
}

fn parse_preview_part(raw: &[u8], allowed: impl FnOnce(&str) -> bool) -> Option<ParsedMail<'_>> {
    let (headers, _) = mailparse::parse_headers(raw).ok()?;
    let content_type = headers.get_first_value("Content-Type").map(|value| mailparse::parse_content_type(&value));
    let mime = content_type.as_ref().map_or("text/plain", |content_type| content_type.mimetype.as_str());
    allowed(mime).then(|| mailparse::parse_mail(raw).ok()).flatten()
}

fn display_part(raw: &[u8], mime: &str) -> Option<String> {
    parse_preview_part(raw, |actual| actual.eq_ignore_ascii_case(mime))?.get_body().ok()
}

fn raster_subtype(subtype: &str) -> bool {
    ["png", "jpeg", "gif", "webp"].iter().any(|allowed| subtype.eq_ignore_ascii_case(allowed))
}

fn raster_mime(mime: &str) -> bool {
    matches!(mime, "image/png" | "image/jpeg" | "image/gif" | "image/webp")
}

fn inline_image(part: &ParsedMail<'_>, id: String) -> Option<InlineImage> {
    let mime = part.ctype.mimetype.as_str();
    if !raster_mime(mime) {
        return None;
    }
    let bytes = part.get_body_raw().ok()?;
    if bytes.is_empty() || bytes.len() > MAX_INLINE_BYTES as usize {
        return None;
    }
    Some(InlineImage { content_id: id, data_uri: format!("data:{mime};base64,{}", STANDARD.encode(bytes)) })
}

fn referenced_image(html: &str, id: &str) -> bool {
    // The renderer resolves CID URLs again after parsing HTML. This filter only avoids unnecessary IMAP reads.
    html.contains(id) || html.contains(&id.replace('@', "%40"))
}

pub(super) fn read_preview<T: Read + Write>(
    session: &mut Session<T>, uid: u32, structure: &BodyStructure<'_>,
) -> Result<MessageContent, ImapFailure> {
    let mut parts = PreviewParts::default();
    preview_parts(structure, &mut Vec::new(), &mut parts);
    let text_parts: Vec<_> = [parts.plain.as_ref(), parts.html.as_ref()].into_iter().flatten().collect();
    let mut decoded = fetch_parts(session, uid, &text_parts)?.into_iter();
    let mut content = MessageContent {
        attachments: parts.attachments, preview_limited: parts.limited, ..Default::default()
    };
    if parts.plain.is_some() {
        match decoded.next().flatten().and_then(|raw| display_part(&raw, "text/plain")) {
            Some(body) => content.body = body,
            None => content.preview_limited = true,
        }
    }
    if parts.html.is_some() {
        match decoded.next().flatten().and_then(|raw| display_part(&raw, "text/html")) {
            Some(html) => content.add_html(html),
            None => content.preview_limited = true,
        }
    }
    if let Some(html) = &content.html {
        let markup = html.to_ascii_lowercase();
        let images: Vec<_> = parts.images.into_iter().filter(|(_, id)| referenced_image(&markup, id)).collect();
        let image_parts: Vec<_> = images.iter().map(|(part, _)| part).collect();
        // A missing image should not make text or HTML unreadable.
        match fetch_parts(session, uid, &image_parts) {
            Ok(data) => {
                for ((_, id), raw) in images.into_iter().zip(data) {
                    let image = raw.as_deref().and_then(|raw| parse_preview_part(raw, raster_mime))
                        .and_then(|part| inline_image(&part, id));
                    if let Some(image) = image {
                        content.inline_images.push(image);
                    } else {
                        content.preview_limited = true;
                    }
                }
            }
            Err(_) => content.preview_limited = true,
        }
    }
    content.finish();
    Ok(content)
}

fn raw_attachment(part: &ParsedMail<'_>, number: &[u32]) -> Option<MailAttachment> {
    let disposition = part.get_content_disposition();
    let mime = &part.ctype.mimetype;
    let name = disposition.params.get("filename").or_else(|| part.ctype.params.get("name"));
    let inline_image = raster_mime(mime) && part.headers.get_first_value("Content-ID").as_deref().and_then(clean_cid).is_some();
    let inferred_file = name.is_some() || (!mime.starts_with("text/") && !mime.starts_with("multipart/"));
    if disposition.disposition == DispositionType::Attachment || mime == "message/rfc822" || inferred_file && !inline_image {
        return Some(MailAttachment { part: number.to_vec(), name: attachment_name(name.map(String::as_str), number, mime) });
    }
    None
}

fn collect_fallback(part: &ParsedMail<'_>, content: &mut MessageContent, number: &mut Vec<u32>) {
    if number.len() > MAX_DEPTH {
        content.preview_limited = true;
        return;
    }
    if let Some(attachment) = raw_attachment(part, number) {
        content.attachments.push(attachment);
        return;
    }
    if !part.subparts.is_empty() {
        for (index, child) in part.subparts.iter().enumerate() {
            number.push(index as u32 + 1);
            collect_fallback(child, content, number);
            number.pop();
        }
        return;
    }
    match part.ctype.mimetype.as_str() {
        "text/plain" if content.body.trim().is_empty() => {
            if let Ok(body) = part.get_body() { content.body = body; }
        }
        "text/html" if content.html.is_none() => {
            if let Ok(html) = part.get_body() { content.add_html(html); }
        }
        mime if mime.starts_with("image/") && content.inline_images.len() < MAX_INLINE_IMAGES => {
            if let Some(image) = part.headers.get_first_value("Content-ID").as_deref()
                .and_then(clean_cid).and_then(|id| inline_image(part, id)) {
                content.inline_images.push(image);
            }
        }
        _ => {}
    }
}

/// Compatibility for servers that omit BODYSTRUCTURE. Never download a large raw message as a fallback.
pub(super) fn read_raw_preview<T: Read + Write>(
    session: &mut Session<T>, uid: u32, size: u32,
) -> Result<MessageContent, ImapFailure> {
    let Some(raw) = raw_message(session, uid, size)? else {
        return Ok(MessageContent { preview_limited: true, ..Default::default() });
    };
    let part = mailparse::parse_mail(&raw).map_err(|_| "mail_message_invalid".to_string())?;
    let mut content = MessageContent::default();
    collect_fallback(&part, &mut content, &mut Vec::new());
    content.finish();
    Ok(content)
}

fn raw_message<T: Read + Write>(
    session: &mut Session<T>, uid: u32, size: u32,
) -> Result<Option<Vec<u8>>, ImapFailure> {
    if size > MAX_BODY_BYTES {
        return Ok(None);
    }
    let limit = MAX_BODY_BYTES + 1;
    let messages = session.uid_fetch(uid.to_string(), format!("(UID BODY.PEEK[]<0.{limit}>)"))?;
    let raw = messages.iter().filter(|fetch| fetch.uid == Some(uid)).find_map(|fetch| fetch.body())
        .ok_or_else(|| MISSING_MESSAGE.to_string())?;
    Ok((raw.len() <= MAX_BODY_BYTES as usize).then(|| raw.to_vec()))
}

pub(super) fn save_attachment<T: Read + Write>(
    session: &mut Session<T>, uid: u32, size: u32, structure: Option<&BodyStructure<'_>>,
    number: &[u32], archive_directory: &Path, destination: &Path,
) -> Result<String, ImapFailure> {
    let missing = || "mail_attachment_missing".to_string();
    if number.len() > MAX_DEPTH || number.contains(&0) {
        return Err(missing().into());
    }
    if let Some(structure) = structure {
        let source = attachment_source(structure, number)?;
        return download::write_attachment(archive_directory, destination, |file| {
            download::fetch_attachment(session, uid, number, source.octets, source.encoding, file)
        });
    }

    download::write_attachment(archive_directory, destination, |file| {
        let raw = raw_message(session, uid, size)?.ok_or_else(missing)?;
        let message = mailparse::parse_mail(&raw).map_err(|_| "mail_message_invalid".to_string())?;
        let mut part = &message;
        for (depth, index) in number.iter().enumerate() {
            if raw_attachment(part, &number[..depth]).is_some() {
                return Err(missing().into());
            }
            part = part.subparts.get(*index as usize - 1).ok_or_else(missing)?;
        }
        raw_attachment(part, number).ok_or_else(missing)?;
        if part.ctype.mimetype.starts_with("multipart/") {
            file.write_all(part.raw_bytes).map_err(download::write_error)?;
        } else {
            let bytes = part.get_body_raw().map_err(|_| "mail_attachment_invalid".to_string())?;
            file.write_all(&bytes).map_err(download::write_error)?;
        }
        Ok(())
    })
}

fn attachment_source<'a>(mut part: &'a BodyStructure<'a>, number: &[u32]) -> Result<AttachmentSource<'a>, ImapFailure> {
    let missing = || "mail_attachment_missing".to_string();
    if number.len() > MAX_DEPTH || number.contains(&0) { return Err(missing().into()); }
    for (depth, index) in number.iter().enumerate() {
        if structured_attachment(part, &number[..depth]).is_some() {
            return Err(missing().into());
        }
        match part {
            BodyStructure::Multipart { bodies, .. } =>
                part = bodies.get(*index as usize - 1).ok_or_else(missing)?,
            _ => return Err(missing().into()),
        }
    }
    structured_attachment(part, number).ok_or_else(|| missing().into())
}

struct BoundedAttachment {
    bytes: Vec<u8>,
}

impl Write for BoundedAttachment {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if data.len() > MAX_ATTACHMENT_BYTES.saturating_sub(self.bytes.len()) {
            return Err(std::io::Error::other("mail_forward_too_large"));
        }
        self.bytes.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

/// Retrieve the referenced MIME part for a forward without persisting another copy of the message.
pub(super) fn forward_attachment<T: Read + Write>(
    session: &mut Session<T>, uid: u32, size: u32, structure: Option<&BodyStructure<'_>>, number: &[u32],
) -> Result<(String, Vec<u8>, String), ImapFailure> {
    if number.len() > MAX_DEPTH || number.contains(&0) {
        return Err("mail_attachment_missing".to_string().into());
    }
    let mut output = BoundedAttachment { bytes: Vec::new() };
    if let Some(structure) = structure {
        let source = attachment_source(structure, number)?;
        // Base64 plus normal MIME line breaks still fits within this encoded limit.
        if source.octets.is_some_and(|size| size as usize > MAX_ATTACHMENT_BYTES * 2) {
            return Err("mail_forward_too_large".to_string().into());
        }
        download::fetch_attachment(session, uid, number, source.octets, source.encoding, &mut output)?;
        return Ok((source.attachment.name, output.bytes, source.mime));
    }

    let raw = raw_message(session, uid, size)?.ok_or_else(|| "mail_attachment_missing".to_string())?;
    let message = mailparse::parse_mail(&raw).map_err(|_| "mail_message_invalid".to_string())?;
    let mut part = &message;
    for (depth, index) in number.iter().enumerate() {
        if *index == 0 || raw_attachment(part, &number[..depth]).is_some() {
            return Err("mail_attachment_missing".to_string().into());
        }
        part = part.subparts.get(*index as usize - 1).ok_or_else(|| "mail_attachment_missing".to_string())?;
    }
    let attachment = raw_attachment(part, number).ok_or_else(|| "mail_attachment_missing".to_string())?;
    if part.ctype.mimetype.starts_with("multipart/") {
        output.write_all(part.raw_bytes).map_err(download::write_error)?;
    } else {
        let bytes = part.get_body_raw().map_err(|_| "mail_attachment_invalid".to_string())?;
        output.write_all(&bytes).map_err(download::write_error)?;
    }
    Ok((attachment.name, output.bytes, part.ctype.mimetype.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forwarded_attachment_buffer_enforces_the_outgoing_file_limit() {
        let mut attachment = BoundedAttachment { bytes: Vec::new() };
        attachment.write_all(&vec![1; MAX_ATTACHMENT_BYTES]).unwrap();
        assert!(attachment.write_all(b"extra").is_err());
        assert_eq!(attachment.bytes.len(), MAX_ATTACHMENT_BYTES);
    }
}
