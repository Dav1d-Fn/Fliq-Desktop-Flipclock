//! In-app updates: which signed GitHub release fits, and installing it.
//!
//! "Release" reads `latest.json` of the newest finished release (`releases/latest` skips
//! pre-releases). "Beta" reads it from the fixed pre-release `beta-channel`, where release.yml
//! puts the file of every newest build, beta or finished.

use semver::Version;
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Url};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

const BETA_ENDPOINT: &str =
    "https://github.com/Dav1d-Fn/Fliq-Desktop-Flipclock/releases/download/beta-channel/latest.json";

/// Error codes for the settings window, which has the texts (`strings.updates.errors`).
const UNSUPPORTED: &str = "unsupported";
const NO_PACKAGE: &str = "no-package";
const OFFLINE: &str = "offline";
const CANCELLED: &str = "cancelled";
const FAILED: &str = "failed";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub version: String,
    /// An older, finished release, offered to leave an installed beta.
    pub goes_back: bool,
}

/// `None` when there is nothing to install on this channel.
#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    beta: bool,
) -> Result<Option<AvailableUpdate>, String> {
    let installed = app.package_info().version.clone();
    Ok(find(&app, beta).await?.map(|update| AvailableUpdate {
        goes_back: Version::parse(&update.version).is_ok_and(|offered| offered < installed),
        version: update.version,
    }))
}

/// Downloads the package, checks its signature, installs it and restarts. Returns only on failure.
#[tauri::command]
pub async fn install_update(app: AppHandle, beta: bool) -> Result<(), String> {
    let update = find(&app, beta).await?.ok_or(NO_PACKAGE)?;
    let package = update.download(|_, _| {}, || {}).await.map_err(|e| {
        eprintln!("fliq: update download failed: {e}");
        reason(&e)
    })?;
    // Waits for the password dialog, so not on the async runtime.
    tauri::async_runtime::spawn_blocking(move || install(&update, &package))
        .await
        .map_err(|_| FAILED)??;
    app.restart();
}

async fn find(app: &AppHandle, beta: bool) -> Result<Option<Update>, String> {
    // Set by the bundler. A plain `cargo build` or `tauri dev` has none and cannot be replaced.
    let kind = match bundle_type() {
        Some(BundleType::Deb) => "deb",
        Some(BundleType::Rpm) => "rpm",
        Some(BundleType::Nsis) => "nsis",
        Some(BundleType::Msi) => "msi",
        _ => return Err(UNSUPPORTED.into()),
    };
    // Exactly this kind of package. The plugin's own fallback would install the .exe next to an
    // .msi installation; betas have no .msi.
    let target = format!("{}-{}-{kind}", std::env::consts::OS, std::env::consts::ARCH);

    let mut builder = app
        .updater_builder()
        .target(target)
        .version_comparator(move |installed, release| offers(&installed, &release.version, beta));
    if beta {
        let endpoint = Url::parse(BETA_ENDPOINT).expect("fixed URL is valid");
        builder = builder.endpoints(vec![endpoint]).map_err(|_| FAILED)?;
    }
    match builder.build().map_err(|_| FAILED)?.check().await {
        Ok(update) => Ok(update),
        // A release from before updates existed has no latest.json.
        Err(Error::ReleaseNotFound) => Ok(None),
        Err(Error::TargetNotFound(_) | Error::TargetsNotFound(_)) => Err(NO_PACKAGE.into()),
        Err(e) => {
            eprintln!("fliq: update check failed: {e}");
            Err(reason(&e).into())
        }
    }
}

/// A wrong signature, for example, is no network problem.
fn reason(error: &Error) -> &'static str {
    match error {
        Error::Reqwest(_) | Error::Network(_) => OFFLINE,
        _ => FAILED,
    }
}

/// Newer versions always. On the release channel an installed beta may also go back to the newest
/// finished release.
fn offers(installed: &Version, offered: &Version, beta: bool) -> bool {
    offered > installed || (!beta && !installed.pre.is_empty() && offered != installed)
}

#[cfg(not(target_os = "linux"))]
fn install(update: &Update, package: &[u8]) -> Result<(), String> {
    // On Windows this starts the installer and ends the app; the installer starts it again.
    update.install(package).map_err(|e| {
        eprintln!("fliq: installing the update failed: {e}");
        FAILED.into()
    })
}

/// Not the plugin's `install`: its plain `rpm -U` refuses the way from 2.3.0-beta.1 to 2.3.0,
/// because rpm sorts the longer version as the newer one, and the way back to an older release.
/// Current rpm also refuses packages without an OpenPGP signature. `download` has already checked
/// the package against Fliq's own key, so that check can go.
#[cfg(target_os = "linux")]
fn install(_: &Update, package: &[u8]) -> Result<(), String> {
    let command: &[&str] = match bundle_type() {
        Some(BundleType::Rpm) => &["rpm", "-U", "--oldpackage", "--nosignature"],
        Some(BundleType::Deb) => &["dpkg", "-i"],
        _ => return Err(UNSUPPORTED.into()),
    };

    // A fresh directory only this user can enter: root is about to install what is in there.
    let directory = tempfile::Builder::new()
        .prefix("fliq-update-")
        .permissions(std::os::unix::fs::PermissionsExt::from_mode(0o700))
        .tempdir()
        .map_err(|_| FAILED)?;
    let file = directory.path().join(format!("fliq.{}", command[0].replace("dpkg", "deb")));
    std::fs::write(&file, package).map_err(|_| FAILED)?;

    let status = std::process::Command::new("pkexec").args(command).arg(&file).status();
    match status.map(|s| s.code()) {
        Ok(Some(0)) => Ok(()),
        // The password dialog was closed.
        Ok(Some(126)) => Err(CANCELLED.into()),
        other => {
            eprintln!("fliq: installing the update failed: {other:?}");
            Err(FAILED.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offered(installed: &str, offered: &str, beta: bool) -> bool {
        offers(&Version::parse(installed).unwrap(), &Version::parse(offered).unwrap(), beta)
    }

    #[test]
    fn newer_versions_are_offered_on_both_channels() {
        for beta in [false, true] {
            assert!(offered("2.3.0", "2.3.1", beta));
            assert!(offered("2.3.0-beta.1", "2.3.0", beta));
            assert!(offered("2.3.0-beta.9", "2.3.0-beta.10", beta));
            assert!(!offered("2.3.0", "2.3.0", beta));
        }
    }

    #[test]
    fn only_a_beta_on_the_release_channel_goes_back() {
        assert!(offered("2.4.0-beta.1", "2.3.0", false));
        assert!(!offered("2.4.0-beta.1", "2.3.0", true));
        assert!(!offered("2.4.0", "2.3.0", false));
    }
}
