//! Optional local runtime. The application and its updater carry no storefront,
//! customer data or credentials. The release pins an exact, closed file set.
use super::{ERROR, PROFILE};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, sync::OnceLock};
use tauri::Manager;

const MANIFEST: &str = "5648aab97533d42c13c95d73aefc500bd332fa8cb0827829de87367f36a563f7";
// Existing machines can upgrade Studio before receiving the new private assets.
const PREVIOUS_MANIFEST: &str = "ebad1bae87b968463b8edde9b8ac383c82edf915fc836eaa8f1f81bc23f68255";
const ARCHIVE_MANIFEST: &str = "4b4962e7ce2590cc986dfecc538ce823f9456bdc03defb356e5a73e09d2c2366";
const LEGACY_MANIFEST: &str = "5343b17a3b5867fb0c46686a07268af01b47dbe6da66dce26050afadf0d19671";
const RELEASE: &str = "release.json";
static INSTALLED: OnceLock<Option<Runtime>> = OnceLock::new();

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Manifest {
    protocol: u32,
    pub(crate) owner: String,
    pub(crate) site: String,
    pub(crate) domain: String,
    files: BTreeMap<String, String>,
}
pub(crate) struct Runtime {
    folder: PathBuf,
    pub(crate) manifest: Manifest,
}

fn regular(path: &Path) -> Result<fs::Metadata, String> {
    let m = path.symlink_metadata().map_err(|_| ERROR)?;
    if m.is_symlink() || !(m.is_dir() || m.is_file()) { return Err(ERROR.into()); }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 { return Err(ERROR.into()); }
    }
    Ok(m)
}

fn parse(bytes: &[u8], pinned: &str) -> Result<Manifest, String> {
    if format!("{:x}", Sha256::digest(bytes)) != pinned { return Err(ERROR.into()); }
    let m: Manifest = serde_json::from_slice(bytes).map_err(|_| ERROR)?;
    if m.protocol != 1 || m.owner.len() != 64 || !m.owner.bytes().all(|b| b.is_ascii_hexdigit())
        || m.site.is_empty() || m.domain.is_empty() || !m.files.contains_key("node.exe")
        || !m.files.contains_key("scripts/desktop-preview.mjs") {
        return Err(ERROR.into());
    }
    Ok(m)
}

impl Runtime {
    pub(super) fn from_profile(profile: &Path) -> Result<Self, String> {
        Self::load(profile, MANIFEST)
            .or_else(|_| Self::load(profile, PREVIOUS_MANIFEST))
            .or_else(|_| Self::load(profile, ARCHIVE_MANIFEST))
            .or_else(|_| Self::load(profile, LEGACY_MANIFEST))
    }

    fn load(profile: &Path, pinned: &str) -> Result<Self, String> {
        regular(profile)?;
        let folder = profile.join("runtime-v1");
        regular(&folder)?;
        let path = folder.join(RELEASE);
        let meta = regular(&path)?;
        if !meta.is_file() || meta.len() > 256 * 1024 { return Err(ERROR.into()); }
        let manifest = parse(&fs::read(path).map_err(|_| ERROR)?, pinned)?;
        Ok(Self { folder, manifest })
    }

    /// Check every asset before spawning the child. In particular unlisted
    /// scripts, native libraries and package.json files must not be loaded.
    pub(super) fn verified_folder(&self) -> Result<&Path, String> {
        regular(self.folder.parent().ok_or(ERROR)?)?;
        let mut stack = vec![self.folder.clone()];
        let mut seen = 0;
        while let Some(dir) = stack.pop() {
            regular(&dir)?;
            for item in fs::read_dir(dir).map_err(|_| ERROR)? {
                let path = item.map_err(|_| ERROR)?.path();
                let meta = regular(&path)?;
                let key = path.strip_prefix(&self.folder).map_err(|_| ERROR)?
                    .to_str().ok_or(ERROR)?.replace(std::path::MAIN_SEPARATOR, "/");
                if meta.is_dir() {
                    let prefix = format!("{key}/");
                    if !self.manifest.files.keys().any(|k| k.starts_with(&prefix)) { return Err(ERROR.into()); }
                    stack.push(path);
                } else if key != RELEASE {
                    let expected = self.manifest.files.get(&key).ok_or(ERROR)?;
                    let mut input = fs::File::open(&path).map_err(|_| ERROR)?;
                    let mut hash = Sha256::new();
                    std::io::copy(&mut input, &mut hash).map_err(|_| ERROR)?;
                    if &format!("{:x}", hash.finalize()) != expected { return Err(ERROR.into()); }
                    seen += 1;
                }
            }
        }
        if seen != self.manifest.files.len() { return Err(ERROR.into()); }
        Ok(&self.folder)
    }
}

pub(crate) fn discover(app: &tauri::AppHandle) {
    INSTALLED.get_or_init(|| {
        if !cfg!(target_os = "windows") || cfg!(feature = "preview") { return None; }
        let dir = app.path().local_data_dir().ok()?.join(PROFILE);
        Runtime::from_profile(&dir).ok()
    });
}

pub(crate) fn installed() -> Option<&'static Runtime> {
    INSTALLED.get()?.as_ref()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn digest(bytes: &[u8]) -> String { format!("{:x}", Sha256::digest(bytes)) }
    #[test]
    fn only_a_pinned_compatible_complete_and_unmodified_runtime_can_start() {
        let home = tempfile::tempdir().unwrap();
        let dir = home.path().join("runtime-v1");
        assert!(Runtime::load(home.path(), MANIFEST).is_err());
        fs::create_dir_all(dir.join("scripts")).unwrap();
        let mut manifest = serde_json::json!({"protocol":1,"site":"demo","domain":"example.test",
            "owner":"3".repeat(64),"files":{"node.exe":digest(b"binary"),"scripts/desktop-preview.mjs":digest(b"script")}});
        let data = manifest.to_string();
        let pinned = digest(data.as_bytes());
        fs::write(dir.join(RELEASE), data).unwrap();
        assert!(Runtime::load(home.path(), MANIFEST).is_err());
        let pack = Runtime::load(home.path(), &pinned).unwrap();
        assert!(pack.verified_folder().is_err());
        fs::write(dir.join("node.exe"), b"binary").unwrap();
        fs::write(dir.join("scripts/desktop-preview.mjs"), b"script").unwrap();
        assert_eq!(pack.verified_folder().unwrap(), dir);
        fs::write(dir.join("scripts/package.json"), b"{}").unwrap();
        assert!(pack.verified_folder().is_err());
        fs::remove_file(dir.join("scripts/package.json")).unwrap();
        fs::write(dir.join("node.exe"), b"changed").unwrap();
        assert!(pack.verified_folder().is_err());
        manifest["protocol"] = serde_json::json!(2);
        let data = manifest.to_string();
        assert!(parse(data.as_bytes(), &digest(data.as_bytes())).is_err());
    }

    #[test]
    #[ignore = "requires a provisioned private runtime for local upgrade checks"]
    fn packaged_runtime_matches_the_desktop_release() {
        let root = std::env::var_os("REPERTICA_RUNTIME_PARENT").unwrap();
        Runtime::load(Path::new(&root), MANIFEST).unwrap().verified_folder().unwrap();
        if let Some(old) = std::env::var_os("REPERTICA_PREVIOUS_RUNTIME_PARENT") {
            Runtime::load(Path::new(&old), PREVIOUS_MANIFEST).unwrap().verified_folder().unwrap();
            Runtime::from_profile(Path::new(&old)).unwrap().verified_folder().unwrap();
        }
    }
}
