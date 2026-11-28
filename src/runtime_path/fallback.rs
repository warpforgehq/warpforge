use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use super::{entries, joined, SYSTEM_DIRS};

const KNOWN_DIRS: &[&str] = &["/opt/homebrew/bin", "/usr/local/bin"];

pub(super) fn path(inherited: &OsStr) -> OsString {
    let home = dirs::home_dir();
    let user = home.as_deref().into_iter().flat_map(user_dirs);
    let system = KNOWN_DIRS.iter().chain(SYSTEM_DIRS).map(PathBuf::from);
    joined(entries(inherited).chain(user.chain(system).filter(|dir| dir.is_dir())))
}

fn user_dirs(home: &Path) -> Vec<PathBuf> {
    let configured = |key| {
        std::env::var_os(key)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    let pnpm = configured("PNPM_HOME");
    let npmrc = configured("NPM_CONFIG_USERCONFIG").unwrap_or_else(|| home.join(".npmrc"));
    let npm = configured("npm_config_prefix")
        .or_else(|| configured("NPM_CONFIG_PREFIX"))
        .or_else(|| npmrc_prefix(&npmrc, home));
    let nvm = configured("NVM_DIR").unwrap_or_else(|| home.join(".nvm"));
    let defaults = [
        ".local/bin",
        ".bun/bin",
        ".cargo/bin",
        ".npm-global/bin",
        "Library/pnpm",
        ".local/share/pnpm",
    ];
    user_bins(home, &defaults, pnpm, npm, &nvm)
}

fn user_bins(
    home: &Path,
    defaults: &[&str],
    pnpm: Option<PathBuf>,
    npm: Option<PathBuf>,
    nvm: &Path,
) -> Vec<PathBuf> {
    let mut bins: Vec<_> = defaults.iter().map(|dir| home.join(dir)).collect();
    bins.extend(pnpm);
    bins.extend(npm.map(|prefix| prefix.join("bin")));
    let current = nvm.join("current/bin");
    if current.is_dir() {
        bins.push(current);
    } else if let Some(default) = nvm_default(nvm) {
        bins.push(default);
    }
    bins.into_iter().filter(|p| p.is_absolute()).collect()
}

fn npmrc_prefix(file: &Path, home: &Path) -> Option<PathBuf> {
    let config = std::fs::read_to_string(file).ok()?;
    let prefix = config
        .lines()
        .filter_map(|line| {
            let (key, value) = line.split_once('=')?;
            (key.trim() == "prefix").then_some(value.trim().trim_matches(['\'', '"']))
        })
        .next_back()?;
    Some(
        prefix
            .strip_prefix("~/")
            .or_else(|| prefix.strip_prefix("${HOME}/"))
            .map_or_else(|| PathBuf::from(prefix), |path| home.join(path)),
    )
}

fn nvm_default(nvm: &Path) -> Option<PathBuf> {
    let alias = std::fs::read_to_string(nvm.join("alias/default")).ok()?;
    let version = alias.trim().trim_start_matches('v');
    if version.is_empty() || !version.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        return None;
    }
    Some(nvm.join(format!("versions/node/v{version}/bin")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_adds_existing_bins_and_keeps_inherited_order() {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        let local = home.join(".local/bin");
        let pnpm = home.join("pnpm");
        let npm_prefix = home.join("npm");
        let npm = npm_prefix.join("bin");
        let nvm = home.join(".nvm");
        let node = nvm.join("versions/node/v22.5.1/bin");
        for dir in [&local, &pnpm, &npm, &node, &nvm.join("alias")] {
            std::fs::create_dir_all(dir).unwrap();
        }
        std::fs::write(nvm.join("alias/default"), "22.5.1\n").unwrap();
        let config = home.join(".npmrc");
        std::fs::write(&config, "prefix = \"${HOME}/npm\"\n").unwrap();
        assert_eq!(npmrc_prefix(&config, home), Some(npm_prefix.clone()));
        let bins = user_bins(
            home,
            &[".local/bin", ".cargo/bin"],
            Some(pnpm.clone()),
            Some(npm_prefix),
            &nvm,
        );
        let result = joined(
            [local.clone()]
                .into_iter()
                .chain(bins.into_iter().filter(|dir| dir.is_dir())),
        );
        assert_eq!(
            entries(&result).collect::<Vec<_>>(),
            [local, pnpm, npm, node]
        );
    }
}
