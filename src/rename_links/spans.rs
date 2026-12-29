//! Link spans: byte/editor offsets, destination guards, path encoding and editor patches.
use super::*;

pub(super) fn same_checkpoint(a: &Checkpoint, b: &Checkpoint) -> bool {
    !a.closed
        && !b.closed
        && a.tabs.len() == b.tabs.len()
        && a.tabs.iter().zip(&b.tabs).all(|(a, b)| {
            a.document == b.document && a.contents == b.contents && a.dirty == b.dirty
        })
}
pub(super) fn byte_at(text: &str, offset: usize) -> Result<usize, String> {
    let mut units = 0;
    for (byte, character) in text.char_indices() {
        if units == offset {
            return Ok(byte);
        }
        units += character.len_utf16();
        if units > offset {
            return Err("A link offset splits a Unicode character.".into());
        }
    }
    if units == offset {
        Ok(text.len())
    } else {
        Err("A link offset is outside its source snapshot.".into())
    }
}
pub(super) fn editor_offset(text: &str, byte: usize) -> usize {
    text[..byte]
        .strip_prefix('\u{feff}')
        .unwrap_or(&text[..byte])
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .encode_utf16()
        .count()
}
pub(super) fn editor_edits(source: &Source) -> Vec<Edit> {
    source
        .edits
        .iter()
        .map(|edit| {
            let prefix = source.text[..edit.from]
                .rsplit(['\r', '\n'])
                .next()
                .unwrap_or("");
            let suffix = source.text[edit.to..]
                .split(['\r', '\n'])
                .next()
                .unwrap_or("");
            let prefix: String = prefix
                .chars()
                .rev()
                .take(80)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect();
            let suffix: String = suffix.chars().take(80).collect();
            Edit {
                from: editor_offset(&source.text, edit.from),
                to: editor_offset(&source.text, edit.to),
                before: edit.before.clone(),
                insert: edit.insert.clone(),
                line: source.text[..edit.from]
                    .replace("\r\n", "\n")
                    .replace('\r', "\n")
                    .matches('\n')
                    .count()
                    + 1,
                context: format!("{prefix}{}{suffix}", edit.before),
                after_context: format!("{prefix}{}{suffix}", edit.insert),
            }
        })
        .collect()
}
pub(super) fn unescape(text: &str) -> String {
    let mut out = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' && chars.peek().is_some_and(|c| c.is_ascii_punctuation()) {
            out.push(chars.next().unwrap());
        } else {
            out.push(c);
        }
    }
    out
}
pub(super) fn guards(text: &str) -> DestinationGuards {
    let bom = if text.starts_with('\u{feff}') { 3 } else { 0 };
    let raw = &text[bom..];
    let mut starts = vec![bom];
    let bytes = raw.as_bytes();
    for (i, &byte) in bytes.iter().enumerate() {
        if byte == b'\n' || (byte == b'\r' && bytes.get(i + 1) != Some(&b'\n')) {
            starts.push(bom + i + 1);
        }
    }
    let offset = |position: comrak::nodes::LineColumn| {
        starts
            .get(position.line.saturating_sub(1))
            .copied()
            .unwrap_or(text.len())
            .saturating_add(position.column.saturating_sub(1))
            .min(text.len())
    };
    // comrak only recognizes LF/CRLF line endings for front matter and blocks.
    // Parse an LF view while `starts` maps every line/column back to raw bytes.
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let arena = comrak::Arena::new();
    let root = comrak::parse_document(&arena, &normalized, &crate::markdown::options());
    let mut allowed = Vec::new();
    let mut excluded = Vec::new();
    for node in root.descendants() {
        let data = node.data.borrow();
        let range = (
            offset(data.sourcepos.start),
            (offset(data.sourcepos.end) + 1).min(text.len()),
        );
        let in_table = node.ancestors().any(|ancestor| {
            matches!(
                ancestor.data.borrow().value,
                comrak::nodes::NodeValue::TableCell
            )
        });
        match &data.value {
            comrak::nodes::NodeValue::Link(link) => {
                if let Some(path) = backlinks::link_path(&link.url) {
                    allowed.push((range.0, range.1, path, false, in_table));
                }
            }
            comrak::nodes::NodeValue::WikiLink(link) if !link.embed => {
                if let Some(path) = backlinks::link_path(&link.url) {
                    allowed.push((range.0, range.1, path, true, in_table));
                }
            }
            comrak::nodes::NodeValue::Code(_)
            | comrak::nodes::NodeValue::CodeBlock(_)
            | comrak::nodes::NodeValue::FrontMatter(_)
            | comrak::nodes::NodeValue::HtmlBlock(_)
            | comrak::nodes::NodeValue::HtmlInline(_) => excluded.push(range),
            _ => {}
        }
    }
    (allowed, excluded)
}

pub(super) fn allowed_span(
    text: &str,
    span: &Span,
    from: usize,
    to: usize,
    path: &str,
    allowed: &[LinkRange],
    excluded: &[ByteRange],
) -> Option<bool> {
    if excluded
        .iter()
        .any(|&(start, end)| from < end && to > start)
    {
        return None;
    }
    if span.reference {
        if !allowed.iter().any(|(_, _, p, w, _)| !w && p == path) {
            return None;
        }
        let prefix = text[..from]
            .rsplit(['\n', '\r'])
            .next()
            .unwrap_or("")
            .trim_end()
            .trim_end_matches('<')
            .trim_end();
        let valid = prefix
            .rfind("]:")
            .is_some_and(|i| prefix[i + 2..].trim().is_empty())
            || (prefix.is_empty()
                && text[..from]
                    .trim_end()
                    .trim_end_matches('<')
                    .trim_end()
                    .ends_with(":"));
        return valid.then_some(false);
    }
    let matched = allowed.iter().find(|(start, end, p, w, in_table)| {
        if p != path || *w != span.wiki {
            return false;
        }
        if from >= *start && to <= *end {
            return true;
        }
        // Table cells unescape `\|` before inline parsing in comrak, which can
        // shift sourcepos left relative to raw bytes on the same table row.
        if *in_table {
            let line_start = text[..from].rfind(['\n', '\r']).map_or(0, |i| i + 1);
            let line_end = text[to..].find(['\n', '\r']).map_or(text.len(), |i| to + i);
            return *start >= line_start && *start <= line_end;
        }
        false
    })?;
    let prefix = text[..from].trim_end();
    let ok = if span.wiki {
        prefix.ends_with("[[")
    } else {
        prefix.ends_with('(') || prefix.ends_with('<')
    };
    ok.then_some(matched.4)
}
pub(super) fn encode(path: &str) -> String {
    let mut out = String::new();
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub(super) fn removed_links(before: &str, after: &str) -> Vec<(String, bool)> {
    let before = backlinks::outgoing(before).unwrap_or_default();
    let after = backlinks::outgoing(after).unwrap_or_default();
    before
        .into_iter()
        .filter(|link| !after.contains(link))
        .collect()
}
