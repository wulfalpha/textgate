// Keep browser launching separate from file grants and note resolution.
use tauri::Url;

fn web_url(href: &str) -> Result<Url, &'static str> {
    let invalid = "Use an HTTP or HTTPS link with a host and no credentials.";
    let (scheme, rest) = href.split_once("://").ok_or(invalid)?;
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || rest.starts_with(['/', '?', '#'])
        || href.contains('\\')
        || href.chars().any(char::is_control)
    {
        return Err(invalid);
    }
    let url = Url::parse(href).map_err(|_| invalid)?;
    if !url.has_host() || !url.username().is_empty() || url.password().is_some() {
        return Err(invalid);
    }
    Ok(url)
}

#[tauri::command]
pub async fn open_web_link(href: String) -> Result<(), String> {
    let url = web_url(&href)?;
    let target = url.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        tauri_plugin_opener::open_url(&target, None::<&str>)
            .map_err(|error| format!("Could not open the browser: {error}"))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_absolute_web_links_without_credentials() {
        for href in [
            "file:///tmp/note",
            "javascript:alert(1)",
            "data:text/html,test",
            "mailto:a@example.org",
            "//example.org",
            "https:///missing",
            "https://",
            "https://host\\path",
            "https://user:pass@example.org",
            "https://example.org/\npath",
            "notes/page.md",
        ] {
            assert!(web_url(href).is_err(), "{href:?}");
        }
        for href in [
            "http://example.org/",
            "https://example.org/a%20b?q=x&y=z#part",
        ] {
            assert_eq!(web_url(href).unwrap().as_str(), href);
        }
        assert_eq!(
            web_url("HTTPS://EXAMPLE.ORG").unwrap().as_str(),
            "https://example.org/"
        );
    }
}
