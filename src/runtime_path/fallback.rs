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

const MAX_ALIAS_HOPS: usize = 5;

fn nvm_default(nvm: &Path) -> Option<PathBuf> {
    let versions = installed_node_versions(&nvm.join("versions/node"));
    let mut alias = "default".to_string();
    for _ in 0..=MAX_ALIAS_HOPS {
        let target = std::fs::read_to_string(nvm.join("alias").join(&alias)).ok()?;
        let target = target.trim();
        let lts = target.strip_prefix("lts/");
        let chosen = match target {
            "node" | "stable" => versions.iter().max_by(|a, b| a.0.cmp(&b.0)),
            _ if lts == Some("*") => highest_lts(&versions),
            _ if lts.is_some() && !nvm.join("alias").join(target).is_file() => {
                highest_lts(&versions)
            }
            _ => match numeric_version(target) {
                Some(prefix) => versions
                    .iter()
                    .filter(|(version, _)| version.starts_with(&prefix))
                    .max_by(|a, b| a.0.cmp(&b.0)),
                None => {
                    alias = target.to_string();
                    continue;
                }
            },
        };
        return chosen.map(|(_, dir)| nvm.join("versions/node").join(dir).join("bin"));
    }
    None
}

fn installed_node_versions(dir: &Path) -> Vec<(Vec<u64>, OsString)> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    read.flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = numeric_version(name.to_str()?.strip_prefix('v')?)?;
            Some((version, name))
        })
        .collect()
}

fn highest_lts(versions: &[(Vec<u64>, OsString)]) -> Option<&(Vec<u64>, OsString)> {
    versions
        .iter()
        .filter(|(version, _)| version[0].is_multiple_of(2))
        .max_by(|a, b| a.0.cmp(&b.0))
}

fn numeric_version(text: &str) -> Option<Vec<u64>> {
    text.trim_start_matches('v')
        .split('.')
        .map(|part| part.parse().ok())
        .collect()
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

    fn nvm_tree(versions: &[&str], aliases: &[(&str, &str)]) -> tempfile::TempDir {
        let temp = tempfile::tempdir().unwrap();
        for version in versions {
            std::fs::create_dir_all(temp.path().join("versions/node").join(version).join("bin"))
                .unwrap();
        }
        for (name, target) in aliases {
            let file = temp.path().join("alias").join(name);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, format!("{target}\n")).unwrap();
        }
        temp
    }

    fn resolved_default(versions: &[&str], aliases: &[(&str, &str)]) -> Option<String> {
        let nvm = nvm_tree(versions, aliases);
        nvm_default(nvm.path()).map(|bin| {
            let version = bin.parent().unwrap().file_name().unwrap();
            version.to_string_lossy().into_owned()
        })
    }

    #[test]
    fn nvm_default_resolves_partial_versions_against_installed_ones() {
        let installed = ["v18.20.4", "v20.9.0", "v20.19.5", "v21.7.3", "v22.5.1"];
        let case = |alias| resolved_default(&installed, &[("default", alias)]);
        assert_eq!(case("20").as_deref(), Some("v20.19.5"));
        assert_eq!(case("v20.9").as_deref(), Some("v20.9.0"));
        assert_eq!(case("18.20.4").as_deref(), Some("v18.20.4"));
        assert_eq!(case("19"), None);
    }

    #[test]
    fn nvm_default_resolves_named_aliases() {
        let installed = ["v18.20.4", "v20.19.5", "v23.1.0"];
        let case = |aliases: &[(&str, &str)]| resolved_default(&installed, aliases);
        assert_eq!(case(&[("default", "node")]).as_deref(), Some("v23.1.0"));
        assert_eq!(case(&[("default", "stable")]).as_deref(), Some("v23.1.0"));
        assert_eq!(case(&[("default", "lts/*")]).as_deref(), Some("v20.19.5"));
        assert_eq!(
            case(&[("default", "lts/hydrogen"), ("lts/hydrogen", "v18.20.4")]).as_deref(),
            Some("v18.20.4")
        );
        assert_eq!(
            case(&[("default", "lts/iron")]).as_deref(),
            Some("v20.19.5")
        );
        assert_eq!(
            case(&[("default", "work"), ("work", "18")]).as_deref(),
            Some("v18.20.4")
        );
    }

    #[test]
    fn nvm_default_stops_after_five_alias_hops() {
        let case = |aliases: &[(&str, &str)]| resolved_default(&["v20.19.5"], aliases);
        let chain = [
            ("default", "a"),
            ("a", "b"),
            ("b", "c"),
            ("c", "d"),
            ("d", "e"),
        ];
        let five_hops = [&chain[..], &[("e", "20")][..]].concat();
        let six_hops = [&chain[..], &[("e", "f"), ("f", "20")][..]].concat();
        assert_eq!(case(&five_hops).as_deref(), Some("v20.19.5"));
        assert_eq!(case(&six_hops), None);
        assert_eq!(case(&[("default", "default")]), None);
    }
}
