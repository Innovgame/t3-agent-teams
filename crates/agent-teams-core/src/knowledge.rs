use crate::{
    Category, Repo,
    run::check_text,
    store::{data_dir, lock_file, save},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Decision,
    Constraint,
    Discovery,
    OpenQuestion,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Entry {
    id: String,
    category: Category,
    kind: Kind,
    text: String,
    sources: Vec<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    entry: Entry,
    hashes: BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Book {
    version: u32,
    revision: u64,
    entries: BTreeMap<String, Record>,
}

#[derive(Serialize)]
pub struct Recall {
    revision: u64,
    current: Vec<Entry>,
    stale: Vec<String>,
}

pub struct Knowledge<'a> {
    repo: &'a Repo,
    path: PathBuf,
}

impl Entry {
    fn validate(&self) -> Result<()> {
        ensure!(
            !self.id.is_empty()
                && self.id.len() <= 80
                && self
                    .id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)),
            "invalid knowledge ID"
        );
        check_text(&self.text)?;
        ensure!(
            (1..=16).contains(&self.sources.len()),
            "expected 1-16 tracked sources"
        );
        let mut seen = BTreeSet::new();
        for path in &self.sources {
            check_text(path)?;
            ensure!(
                seen.insert(path)
                    && !path.contains(['\\', ':', '\0'])
                    && path.split('/').all(|s| !matches!(s, "" | "." | "..")),
                "invalid or duplicate source"
            );
        }
        Ok(())
    }
    fn proof(&self, repo: &Repo, tracked: &BTreeSet<String>) -> Result<BTreeMap<String, String>> {
        self.sources
            .iter()
            .map(|path| {
                ensure!(
                    tracked.contains(path),
                    "source must be a tracked regular file"
                );
                Ok((path.clone(), repo.evidence_hash(path)?))
            })
            .collect()
    }
}

impl<'a> Knowledge<'a> {
    pub fn open(repo: &'a Repo, home: &Path) -> Result<Self> {
        let dir = data_dir(repo, home, &["knowledge"])?;
        let path = dir.join(format!("{}.json", repo.project_key()?));
        Ok(Self { repo, path })
    }
    fn load(&self) -> Result<Book> {
        if !self.path.try_exists()? {
            return Ok(Book {
                version: 1,
                revision: 0,
                entries: BTreeMap::new(),
            });
        }
        ensure!(
            self.path.symlink_metadata()?.is_file(),
            "invalid knowledge file"
        );
        let book: Book = serde_json::from_reader(File::open(&self.path)?)
            .map_err(|_| anyhow::anyhow!("invalid knowledge data"))?;
        ensure!(book.version == 1, "unsupported knowledge version");
        for (id, record) in &book.entries {
            record.entry.validate()?;
            ensure!(
                *id == record.entry.id && record.entry.sources.len() == record.hashes.len(),
                "inconsistent knowledge record"
            );
        }
        Ok(book)
    }

    pub fn recall(&self, role: &str, category: Option<Category>) -> Result<Recall> {
        ensure!(
            matches!(role, "orchestrator" | "builder" | "researcher" | "designer"),
            "knowledge unavailable for this role"
        );
        let book = self.load()?;
        let tracked = self.repo.tracked_files()?;
        let mut candidates = Vec::new();
        let mut result = Recall {
            revision: book.revision,
            current: vec![],
            stale: vec![],
        };
        for (id, record) in book.entries {
            if category.is_some_and(|c| c != record.entry.category) {
                continue;
            }
            if record
                .entry
                .proof(self.repo, &tracked)
                .is_ok_and(|proof| proof == record.hashes)
            {
                candidates.push(record);
            } else {
                result.stale.push(id);
            }
        }
        // Recheck early sources after hashing later files.
        if !candidates.is_empty() {
            let tracked = self.repo.tracked_files()?;
            for record in candidates {
                if record
                    .entry
                    .proof(self.repo, &tracked)
                    .is_ok_and(|p| p == record.hashes)
                {
                    result.current.push(record.entry);
                } else {
                    result.stale.push(record.entry.id);
                }
            }
            result.stale.sort();
        }
        Ok(result)
    }

    fn update(&self, revision: u64, change: impl FnOnce(&mut Book) -> Result<()>) -> Result<u64> {
        fs::create_dir_all(self.path.parent().unwrap())?;
        let _guard = lock_file(&self.path.with_extension("lock"))?;
        let mut book = self.load()?;
        ensure!(book.revision == revision, "knowledge revision conflict");
        change(&mut book)?;
        book.revision = revision
            .checked_add(1)
            .context("knowledge revision exhausted")?;
        save(&self.path, &book)?;
        Ok(book.revision)
    }

    pub fn put(&self, revision: u64, entry: Entry) -> Result<u64> {
        self.update(revision, |book| {
            entry.validate()?;
            let hashes = entry.proof(self.repo, &self.repo.tracked_files()?)?;
            ensure!(
                hashes == entry.proof(self.repo, &self.repo.tracked_files()?)?,
                "knowledge sources changed during capture"
            );
            book.entries
                .insert(entry.id.clone(), Record { entry, hashes });
            Ok(())
        })
    }
    pub fn remove(&self, revision: u64, id: &str) -> Result<u64> {
        self.update(revision, |book| {
            ensure!(book.entries.remove(id).is_some(), "unknown knowledge ID");
            Ok(())
        })
    }
}
