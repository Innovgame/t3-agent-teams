use anyhow::{Context, Result, bail, ensure};
use blake3::Hasher;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::Duration,
};
use wait_timeout::ChildExt;

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Snapshot {
    pub id: String,
    pub head: String,
    pub branch: Option<String>,
}

pub struct Repo {
    root: PathBuf,
    git_dir: PathBuf,
}

fn git(dir: &Path, args: &[&str]) -> Result<Vec<u8>> {
    let mut cmd = Command::new("git");
    for var in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_PREFIX",
    ] {
        cmd.env_remove(var);
    }
    let mut child = cmd
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .arg("--no-optional-locks")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .context("cannot start git")?;
    let mut pipe = child.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut data = Vec::new();
        pipe.read_to_end(&mut data).map(|_| data)
    });
    let Some(status) = child.wait_timeout(Duration::from_secs(30))? else {
        let _ = child.kill();
        let _ = child.wait();
        bail!("git {} timed out", args[0]);
    };
    ensure!(status.success(), "git {args:?} failed");
    reader
        .join()
        .map_err(|_| anyhow::anyhow!("git reader failed"))?
        .map_err(Into::into)
}

fn line(dir: &Path, args: &[&str]) -> Result<String> {
    let mut result = String::from_utf8(git(dir, args)?)?;
    if result.ends_with('\n') {
        result.pop();
    }
    Ok(result)
}

// Frame variable-length fields so adjacent file names and contents cannot collide.
fn field(hash: &mut Hasher, bytes: &[u8]) {
    hash.update(&(bytes.len() as u64).to_le_bytes());
    hash.update(bytes);
}

impl Repo {
    pub fn open(path: &Path) -> Result<Self> {
        let root = fs::canonicalize(line(path, &["rev-parse", "--show-toplevel"])?)?;
        let git_dir = fs::canonicalize(line(&root, &["rev-parse", "--absolute-git-dir"])?)?;
        Ok(Self { root, git_dir })
    }

    pub fn key(&self) -> String {
        let mut hash = Hasher::new();
        for p in [&self.root, &self.git_dir] {
            field(&mut hash, p.as_os_str().as_encoded_bytes());
        }
        hash.finalize().to_hex().to_string()
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn manifest(&self) -> Result<Manifest> {
        let head = line(&self.root, &["rev-parse", "--verify", "HEAD"])?;
        let branch = line(&self.root, &["rev-parse", "--symbolic-full-name", "HEAD"])?;
        let index = git(&self.root, &["ls-files", "--stage", "-v", "-z"])?;
        // An intent-to-add entry and a staged empty file share the same blob ID.
        let staged = git(
            &self.root,
            &[
                "diff",
                "--cached",
                "--ita-invisible-in-index",
                "--name-only",
                "--no-ext-diff",
                "--no-renames",
                "-z",
                "HEAD",
                "--",
            ],
        )?;
        let others = git(
            &self.root,
            &["ls-files", "--others", "--exclude-standard", "-z"],
        )?;
        Ok(Manifest {
            head,
            branch,
            index,
            staged,
            others,
        })
    }

    pub fn snapshot(&self) -> Result<Snapshot> {
        let m = self.manifest()?;
        let mut hash = Hasher::new();
        hash.update(b"agent-teams/snapshot/v1");
        for bytes in [
            m.head.as_bytes(),
            m.branch.as_bytes(),
            &m.index,
            &m.staged,
            &m.others,
        ] {
            field(&mut hash, bytes);
        }
        for entry in m.index.split(|b| *b == 0).filter(|v| !v.is_empty()) {
            let tab = entry
                .iter()
                .position(|b| *b == b'\t')
                .context("invalid index entry")?;
            ensure!(entry[..tab].ends_with(b" 0"), "unmerged index");
            ensure!(
                entry.get(2..9) != Some(b"160000 "),
                "submodules are unsupported"
            );
            self.hash_file(&mut hash, &entry[tab + 1..], true)?;
        }
        for name in m.others.split(|b| *b == 0).filter(|v| !v.is_empty()) {
            self.hash_file(&mut hash, name, false)?;
        }
        ensure!(self.manifest()? == m, "Git state changed during snapshot");
        Ok(Snapshot {
            id: hash.finalize().to_hex().to_string(),
            head: m.head,
            branch: (m.branch != "HEAD").then_some(m.branch),
        })
    }

    fn hash_file(&self, hash: &mut Hasher, name: &[u8], tracked: bool) -> Result<()> {
        let rel = Path::new(std::str::from_utf8(name).context("non-UTF-8 Git path")?);
        ensure!(
            rel.components().all(|c| matches!(c, Component::Normal(_))),
            "invalid Git path"
        );
        let mut path = self.root.clone();
        let mut parts = rel.components().peekable();
        while let Some(part) = parts.next() {
            path.push(part);
            let meta = match fs::symlink_metadata(&path) {
                Ok(meta) => meta,
                Err(e) if tracked && e.kind() == io::ErrorKind::NotFound => {
                    hash.update(b"D");
                    return Ok(());
                }
                Err(e) => return Err(e).with_context(|| format!("stat {}", path.display())),
            };
            if parts.peek().is_some() {
                ensure!(
                    meta.is_dir() && !is_link(&meta),
                    "unsafe parent {}",
                    path.display()
                );
                continue;
            }
            if meta.is_symlink() {
                hash.update(b"L");
                field(hash, fs::read_link(&path)?.as_os_str().as_encoded_bytes());
            } else {
                ensure!(
                    meta.is_file() && !is_link(&meta),
                    "unsupported entry {}",
                    path.display()
                );
                hash.update(b"F");
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    hash.update(&(meta.permissions().mode() & 0o111).to_le_bytes());
                }
                let mut content = Hasher::new();
                let mut file = fs::File::open(&path)?;
                let bytes = io::copy(&mut file, &mut content)?;
                let after = fs::symlink_metadata(&path)?;
                ensure!(
                    bytes == meta.len()
                        && bytes == after.len()
                        && meta.modified()? == after.modified()?,
                    "{} changed while hashing",
                    path.display()
                );
                hash.update(content.finalize().as_bytes());
            }
        }
        Ok(())
    }
}

#[cfg(windows)]
fn is_link(meta: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    meta.file_attributes() & 0x400 != 0
}
#[cfg(not(windows))]
fn is_link(meta: &fs::Metadata) -> bool {
    meta.is_symlink()
}

#[derive(PartialEq)]
struct Manifest {
    head: String,
    branch: String,
    index: Vec<u8>,
    staged: Vec<u8>,
    others: Vec<u8>,
}
