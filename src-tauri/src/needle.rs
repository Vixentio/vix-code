//! What a search over chats looks for, and how it is found fast (lane_history.rs, session_index.rs): the words as one
//! phrase, or each of them somewhere in the same message, in any case and across line breaks. Files are JSON Lines as
//! `serde_json` writes them; one part of the words that such a line must hold as it is (`probe`) is looked for in the
//! whole file first, and only the lines that hold it are read as JSON.

use std::ops::RangeInclusive;

use memchr::memmem::FinderRev;

/// A search's words, in characters.
pub(crate) const QUERY: RangeInclusive<usize> = 2..=200;
/// Words looked for apart from each other; past this many only the phrase counts.
const MOST_WORDS: usize = 12;
/// A snippet's characters (before its ellipses), and how many of them come before the match.
const SNIPPET: usize = 160;
const SNIPPET_LEAD: usize = 40;

pub(crate) struct Needle {
    phrase: String,
    words: Vec<String>,
    /// The longest run of plain ASCII in one word: JSON writes it as it is. None: every line that isn't ASCII is read.
    probe: Option<FinderRev<'static>>,
}

/// Where a text says the words (a byte offset on a character boundary), and whether as the phrase.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Match {
    pub start: usize,
    pub whole: bool,
}

impl Needle {
    /// None for words that are too few or too many.
    pub(crate) fn new(query: &str) -> Option<Self> {
        let query = query.trim();
        if !QUERY.contains(&query.chars().count()) {
            return None;
        }
        let words: Vec<String> = query.to_lowercase().split_whitespace().map(str::to_owned).collect();
        let probe = words
            .iter()
            .flat_map(|word| word.split(|c: char| !c.is_ascii_graphic() || c == '"' || c == '\\'))
            .max_by_key(|run| run.len())
            .filter(|run| !run.is_empty())
            .map(|run| FinderRev::new(run.as_bytes()).into_owned());
        Some(Needle {
            phrase: words.join(" "),
            words,
            probe,
        })
    }

    /// Where `text` says the words: the phrase first, else the first of the words when it holds all of them.
    pub(crate) fn find(&self, text: &str) -> Option<Match> {
        // Lowercase can change a character's length, so each character's place is kept to map a find back to it.
        let mut folded = String::with_capacity(text.len());
        let mut starts = Vec::with_capacity(text.len());
        let mut space = true;
        for (at, c) in text.char_indices() {
            if c.is_whitespace() {
                if !space {
                    starts.push((folded.len(), at));
                    folded.push(' ');
                }
                space = true;
                continue;
            }
            space = false;
            starts.push((folded.len(), at));
            if c.is_ascii() {
                folded.push(c.to_ascii_lowercase());
            } else {
                folded.extend(c.to_lowercase());
            }
        }
        let (found, whole) = match folded.find(&self.phrase) {
            Some(found) => (found, true),
            None if self.words.len() > 1 && self.words.len() <= MOST_WORDS => {
                let places: Option<Vec<usize>> = self.words.iter().map(|word| folded.find(word)).collect();
                (places?.into_iter().min()?, false)
            }
            None => return None,
        };
        let index = starts.partition_point(|(place, _)| *place <= found).checked_sub(1)?;
        Some(Match {
            start: starts[index].1,
            whole,
        })
    }

    /// The whole lines of `data` that may hold the words, last line first.
    pub(crate) fn lines<'a>(&'a self, data: &'a [u8]) -> Lines<'a> {
        let end = memchr::memrchr(b'\n', data).map_or(0, |at| at + 1);
        Lines {
            needle: self,
            data: &data[..end],
            lowered: self.probe.is_some().then(|| data[..end].to_ascii_lowercase()),
            end,
        }
    }
}

pub(crate) struct Lines<'a> {
    needle: &'a Needle,
    data: &'a [u8],
    lowered: Option<Vec<u8>>,
    /// What's still to be looked at ends here, just past a line break.
    end: usize,
}

impl<'a> Iterator for Lines<'a> {
    /// A line's first byte in the data, and the line without its break.
    type Item = (usize, &'a [u8]);

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.end == 0 {
                return None;
            }
            let inside = match (&self.needle.probe, &self.lowered) {
                (Some(probe), Some(lowered)) => probe.rfind(&lowered[..self.end])?,
                _ => self.end - 1,
            };
            let start = memchr::memrchr(b'\n', &self.data[..inside]).map_or(0, |at| at + 1);
            let stop = memchr::memchr(b'\n', &self.data[inside..self.end]).map_or(self.end, |at| inside + at);
            self.end = start;
            let line = &self.data[start..stop];
            if self.lowered.is_some() || !line.is_ascii() {
                return Some((start, line));
            }
        }
    }
}

/// About `SNIPPET` characters of `words` around `start`, cut on character boundaries with "…" where cut, whitespace
/// runs as one space.
pub(crate) fn snippet(words: &str, start: usize) -> String {
    let back = |to: usize, count: usize| {
        if count == 0 {
            return to;
        }
        words[..to].char_indices().rev().nth(count - 1).map_or(0, |(at, _)| at)
    };
    let mut from = back(start, SNIPPET_LEAD);
    let mut to = words[from..].char_indices().nth(SNIPPET).map_or(words.len(), |(at, _)| from + at);
    let taken = words[from..to].chars().count();
    if to == words.len() && taken < SNIPPET {
        from = back(from, SNIPPET - taken);
        to = words[from..].char_indices().nth(SNIPPET).map_or(words.len(), |(at, _)| from + at);
    }
    let mut text = String::new();
    if from > 0 {
        text.push('…');
    }
    text.push_str(&words[from..to].split_whitespace().collect::<Vec<_>>().join(" "));
    if to < words.len() {
        text.push('…');
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(query: &str, data: &str) -> Vec<String> {
        let needle = Needle::new(query).unwrap();
        let found = needle
            .lines(data.as_bytes())
            .map(|(_, line)| String::from_utf8_lossy(line).into_owned())
            .collect();
        found
    }

    #[test]
    fn the_phrase_counts_across_line_breaks_and_in_any_case_and_apart_words_come_second() {
        let needle = Needle::new("  Tax   table ").unwrap();
        assert_eq!(needle.find("the TAX\n  Table"), Some(Match { start: 4, whole: true }));
        assert_eq!(needle.find("a table with tax"), Some(Match { start: 2, whole: false }));
        assert_eq!(needle.find("a table alone"), None);
        assert_eq!(
            Needle::new("ÖDEME").unwrap().find("Önce ödeme"),
            Some(Match { start: 6, whole: true })
        );
        assert!(Needle::new("x").is_none() && Needle::new(&"x".repeat(201)).is_none());
        // A letter that grows in lowercase before the match still maps back to its place.
        let text = "İİ needle";
        assert_eq!(needle_at(text, "needle"), text.find("needle").unwrap());
    }

    fn needle_at(text: &str, query: &str) -> usize {
        Needle::new(query).unwrap().find(text).unwrap().start
    }

    #[test]
    fn only_lines_that_may_hold_the_words_come_newest_first() {
        let data = "{\"x\":\"one Tax\"}\n{\"x\":\"two\"}\n{\"x\":\"tax three\"}\n{\"x\":\"tax cut short";
        assert_eq!(lines("tax", data), ["{\"x\":\"tax three\"}", "{\"x\":\"one Tax\"}"]);
        // Words JSON escapes are looked for by their plain part.
        assert_eq!(lines("say \"hi\"", "{\"x\":\"say \\\"hi\\\"\"}\n").len(), 1);
        // Nothing plain to look for: the lines that aren't ASCII.
        assert_eq!(lines("öğ", "{\"x\":\"abc\"}\n{\"x\":\"ÖĞE\"}\n"), ["{\"x\":\"ÖĞE\"}"]);
        assert!(lines("tax", "").is_empty() && lines("tax", "tax").is_empty());
    }
}
