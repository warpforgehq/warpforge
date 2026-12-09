//! The `worktree.seed` step: clone build directories from the project root
//! into a new checkout copy-on-write, so it starts with warm caches instead of
//! a full install and rebuild. A filesystem that cannot clone is skipped.

use std::io;
use std::path::Path;

use anyhow::{bail, Context, Result};

/// Clones the directory `src` to `dst`, which must not exist yet.
/// Fails with [`io::ErrorKind::Unsupported`] when the filesystem cannot clone.
pub(super) type Cloner = fn(&Path, &Path) -> io::Result<()>;

/// Clone each configured directory of `root` into the same relative path in
/// `dest`. A directory missing from the root, or already present in the
/// worktree, is left alone.
///
/// @param root The project root.
/// @param dest The new worktree.
/// @param dirs Directories relative to `root`, already validated.
/// @param cloner Performs one clone.
/// @returns How many directories were cloned.
pub(super) fn seed_dirs(
    root: &Path,
    dest: &Path,
    dirs: &[String],
    cloner: Cloner,
) -> Result<usize> {
    let root_real = root.canonicalize().context("resolving the project root")?;
    let dest_real = dest.canonicalize().context("resolving the worktree")?;
    let mut cloned = 0;
    for dir in dirs {
        let rel = Path::new(dir.trim_end_matches(['/', '\\']));
        let src = root.join(rel);
        let Ok(meta) = src.symlink_metadata() else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        if !src.canonicalize()?.starts_with(&root_real) {
            bail!("{dir} resolves outside the project");
        }
        let target = dest.join(rel);
        if target.symlink_metadata().is_ok() {
            continue;
        }
        let parent = target.parent().context("directory has no parent")?;
        std::fs::create_dir_all(parent)?;
        if !parent.canonicalize()?.starts_with(&dest_real) {
            bail!("{dir} resolves outside the worktree");
        }
        match cloner(&src, &target) {
            Ok(()) => cloned += 1,
            Err(e) if e.kind() == io::ErrorKind::Unsupported => {
                eprintln!("[worktree] not seeding {dir}: the filesystem cannot clone it");
            }
            Err(e) => {
                let _ = std::fs::remove_dir_all(&target);
                return Err(e).with_context(|| format!("seeding {dir}"));
            }
        }
    }
    Ok(cloned)
}

/// Clone a directory tree with APFS `clonefile(2)`.
///
/// Not `cp -c`: it silently falls back to a full copy when cloning fails, and
/// a full copy of a build directory is what seeding exists to avoid.
#[cfg(target_os = "macos")]
pub(super) fn clone_dir(src: &Path, dst: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    use libc::{c_char, c_int};

    extern "C" {
        fn clonefile(src: *const c_char, dst: *const c_char, flags: u32) -> c_int;
    }
    const CLONE_NOFOLLOW: u32 = 0x0001;

    let src = CString::new(src.as_os_str().as_bytes())?;
    let dst = CString::new(dst.as_os_str().as_bytes())?;
    // SAFETY: both pointers are NUL-terminated strings that outlive the call.
    if unsafe { clonefile(src.as_ptr(), dst.as_ptr(), CLONE_NOFOLLOW) } == 0 {
        return Ok(());
    }
    let err = io::Error::last_os_error();
    match err.raw_os_error() {
        Some(libc::ENOTSUP | libc::EXDEV) => Err(io::ErrorKind::Unsupported.into()),
        _ => Err(err),
    }
}

/// Copy-on-write cloning is implemented only for APFS.
#[cfg(not(target_os = "macos"))]
pub(super) fn clone_dir(_src: &Path, _dst: &Path) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}
