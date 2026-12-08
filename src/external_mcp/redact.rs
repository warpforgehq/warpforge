//! What agent-authored text looks like once it leaves the machine: secrets and
//! host paths removed, and length bounded. Redaction errs towards hiding a
//! line; callers are told when anything was hidden or cut.

use crate::daemon::acp::redact_secrets;

pub const HIDDEN_PATH: &str = "<host-path>";

/// Substrings that hide a whole line, matched without case. The native
/// `redact_secrets` matches whole words only and misses `OPENAI_API_KEY`.
const MARKERS: &[&str] = &[
    "password",
    "passwd",
    "secret",
    "api_key",
    "apikey",
    "api-key",
    "_token",
    "token=",
    "token:",
    "private_key",
    "privatekey",
    "authorization:",
    "bearer ",
    "cookie:",
    "credential",
];

/// Prefixes of well-known credential formats, with the shortest real length.
const TOKEN_PREFIXES: &[(&str, usize)] = &[
    ("sk-", 20),
    ("sk_live_", 20),
    ("ghp_", 20),
    ("gho_", 20),
    ("ghu_", 20),
    ("ghs_", 20),
    ("ghr_", 20),
    ("github_pat_", 20),
    ("glpat-", 20),
    ("xoxb-", 20),
    ("xoxp-", 20),
    ("AKIA", 20),
    ("AIza", 30),
    ("eyJ", 40),
];

const HOST_ROOTS: &[&str] = &[
    "/Users/",
    "/home/",
    "/private/",
    "/var/",
    "/tmp/",
    "/etc/",
    "/Volumes/",
    "/opt/",
    "/Library/",
    "/Applications/",
    "/root/",
    "~/",
];

#[derive(Debug, Clone, PartialEq)]
pub struct Shown {
    pub text: String,
    /// Something was removed. Relativizing a worktree path does not count.
    pub redacted: bool,
    pub truncated: bool,
}

impl Shown {
    pub fn complete(&self) -> bool {
        !self.redacted && !self.truncated
    }
}

/// Which end of an over-long text to keep.
#[derive(Clone, Copy)]
pub enum Keep {
    Start,
    End,
}

/// `text` made safe to send, at most `limit` characters.
/// @param worktree the task's worktree, shown as `<worktree>`
pub fn show(text: &str, worktree: Option<&str>, limit: usize, keep: Keep) -> Shown {
    let mut redacted = false;
    let mut in_key = false;
    let mut lines = Vec::new();
    for line in text.lines() {
        let begins_key = line.contains("-----BEGIN") && line.contains("PRIVATE KEY");
        if in_key || begins_key || holds_secret(line) {
            in_key = (in_key || begins_key) && !line.contains("-----END");
            redacted = true;
            lines.push("[REDACTED]".to_string());
            continue;
        }
        let line = match worktree.filter(|path| !path.is_empty()) {
            Some(path) => line.replace(path, "<worktree>"),
            None => line.to_string(),
        };
        let (line, hidden) = hide_host_paths(&line);
        redacted |= hidden;
        lines.push(line);
    }
    let joined = lines.join("\n");
    let length = joined.chars().count();
    let truncated = length > limit;
    let text = match keep {
        _ if !truncated => joined,
        Keep::Start => joined.chars().take(limit).collect(),
        Keep::End => joined.chars().skip(length - limit).collect(),
    };
    Shown {
        text,
        redacted,
        truncated,
    }
}

fn holds_secret(line: &str) -> bool {
    if redact_secrets(line) != line {
        return true;
    }
    let lower = line.to_ascii_lowercase();
    if MARKERS.iter().any(|marker| lower.contains(marker)) {
        return true;
    }
    // `scheme://user:password@host`
    if line.split("://").skip(1).any(|rest| {
        let authority = rest.split(['/', ' ', '"', '\'']).next().unwrap_or_default();
        authority
            .split_once('@')
            .is_some_and(|(user, _)| user.contains(':'))
    }) {
        return true;
    }
    line.split(|c: char| !c.is_ascii_alphanumeric() && !"-_.".contains(c))
        .any(|word| {
            TOKEN_PREFIXES
                .iter()
                .any(|(prefix, length)| word.starts_with(prefix) && word.len() >= *length)
        })
}

/// Replace absolute paths under the usual host roots. A quoted path ends at its
/// quote, so one with spaces is hidden whole.
fn hide_host_paths(line: &str) -> (String, bool) {
    let mut out = String::new();
    let mut rest = line;
    let mut hidden = false;
    let mut previous: Option<char> = None;
    while let Some(c) = rest.chars().next() {
        let boundary = previous.is_none_or(|p| !p.is_alphanumeric() && !"_.-".contains(p));
        if boundary && HOST_ROOTS.iter().any(|root| rest.starts_with(root)) {
            let quote = previous.filter(|p| matches!(p, '"' | '\'' | '`'));
            let end = rest
                .find(|c: char| match quote {
                    Some(quote) => c == quote || c == '\\',
                    None => c.is_whitespace() || "\"'`)]}>,;|".contains(c),
                })
                .unwrap_or(rest.len());
            out.push_str(HIDDEN_PATH);
            rest = &rest[end..];
            previous = Some('>');
            hidden = true;
            continue;
        }
        out.push(c);
        previous = Some(c);
        rest = &rest[c.len_utf8()..];
    }
    (out, hidden)
}

/// File names whose contents are never returned.
pub fn sensitive_file(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    name.starts_with(".env")
        || name.starts_with("id_rsa")
        || name.starts_with("id_ed25519")
        || name == ".npmrc"
        || name == ".netrc"
        || [".pem", ".key", ".p12", ".pfx", ".keystore"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
        || ["credential", "secret"]
            .iter()
            .any(|word| name.contains(word))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(input: &str) -> Shown {
        show(
            input,
            Some("/Users/o/p/.warpforge/worktrees/t_1"),
            500,
            Keep::Start,
        )
    }

    #[test]
    fn secrets_are_hidden_line_by_line() {
        for line in [
            "OPENAI_API_KEY=abc",
            "export GH_TOKEN=abc",
            "Authorization: Bearer abc.def",
            "db password is hunter2",
            "clone https://me:pw@example.com/r.git",
            "key sk-proj-abcdefghijklmnopqrstuvwx",
            "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJvd25lciJ9.c2lnbmF0dXJl",
        ] {
            let shown = text(line);
            assert_eq!(shown.text, "[REDACTED]", "{line}");
            assert!(shown.redacted, "{line}");
        }
        let key = "a\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----\nb";
        assert_eq!(text(key).text, "a\n[REDACTED]\n[REDACTED]\n[REDACTED]\nb");
    }

    #[test]
    fn worktree_paths_become_relative_and_other_host_paths_are_hidden() {
        let own = text("edited /Users/o/p/.warpforge/worktrees/t_1/src/a.rs");
        assert_eq!(own.text, "edited <worktree>/src/a.rs");
        assert!(own.complete());
        let other = text("read \"/Users/o/My Files/notes.txt\" and /etc/hosts, then docs/tmp/x");
        assert_eq!(
            other.text,
            "read \"<host-path>\" and <host-path>, then docs/tmp/x"
        );
        assert!(other.redacted);
        assert_eq!(
            text("see https://example.com/var/x").text,
            "see https://example.com/var/x"
        );
    }

    #[test]
    fn long_text_is_cut_at_the_requested_end() {
        let head = show("abcdef", None, 3, Keep::Start);
        assert_eq!((head.text.as_str(), head.truncated), ("abc", true));
        assert_eq!(show("abcdef", None, 3, Keep::End).text, "def");
        assert!(sensitive_file("app/.env.local") && sensitive_file("certs/server.pem"));
        assert!(!sensitive_file("src/environment.rs"));
    }
}
